// Markdown has no step that puts a file on an input, so this scene is a
// `test()` and sets the file through Playwright.

import { readFile } from 'node:fs/promises'
import { test } from '@scenetest/scenes'
import { supabase } from '../support/db'

// The app stores the upload as `<stem>-<time hash>.<ext>`.
const FILE_STEM = 'scene-avatar'
const IMAGE = new URL('../../public/favicon.png', import.meta.url)

/** Puts the profile back as the seed has it, and deletes the uploads. */
async function removeAvatar(uid: string) {
	await supabase
		.from('user_profile')
		.update({ avatar_path: null })
		.eq('uid', uid)
		.throwOnError()
	const avatars = supabase.storage.from('avatars')
	const { data: uploads } = await avatars.list('', { search: FILE_STEM })
	if (uploads?.length) await avatars.remove(uploads.map((file) => file.name))
}

// learner3 has no avatar in the seed of either team, so the profile shows a
// picture only when the upload was saved.
test('learner3 uploads an avatar image and sees it on their profile', async ({
	actor,
}) => {
	const learner3 = await actor('learner3')
	const buffer = await readFile(IMAGE)
	await removeAvatar(learner3.key)

	try {
		await learner3
			.openTo('/profile')
			.see('update-profile-form')
			.notSee('profile-avatar')
			.do((page) =>
				page.getByTestId('avatar-upload-input').setInputFiles({
					name: `${FILE_STEM}.png`,
					mimeType: 'image/png',
					buffer,
				})
			)
			.seeToast('toast-success')
			.click('update-profile-form submit-button')
			.seeToast('toast-success')
			.see('profile-avatar')
			.do(async (page) => {
				const src = await page.getByTestId('profile-avatar').getAttribute('src')
				if (!src?.includes(FILE_STEM))
					throw new Error(`the profile shows another picture: ${src}`)
			})
	} finally {
		await removeAvatar(learner3.key)
	}
})
