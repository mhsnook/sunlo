# a user asks for a new email address and is told to confirm it

Each scene in this file makes its own user and deletes it afterwards. A
password change ends every other session of its user, so a seeded user would
lose the session that the rest of the run shares.

cleanup: supabase.auth.admin.deleteUser('[disposable-user.key]')
cleanup: supabase.from('user_profile').delete().eq('uid', '[disposable-user.key]')
setup: supabase.auth.admin.createUser({ id: '[disposable-user.key]', email: '[disposable-user.email]', password: '[disposable-user.password]', email_confirm: true })

disposable-user:

- login
- click sidebar-profile-settings-link
- see profile-page
- click change-email-link
- typeInto change-email-form email-input [self.newEmail]
- click change-email-form submit-button
- seeToast toast-success
- see change-email-pending

# a user changes their password and logs in with the new one

cleanup: supabase.auth.admin.deleteUser('[disposable-user.key]')
cleanup: supabase.from('user_profile').delete().eq('uid', '[disposable-user.key]')
setup: supabase.auth.admin.createUser({ id: '[disposable-user.key]', email: '[disposable-user.email]', password: '[disposable-user.password]', email_confirm: true })

disposable-user:

- login
- click sidebar-profile-settings-link
- see profile-page
- click change-password-link
- typeInto password-reset-form password-input [self.newPassword]
- click password-reset-form submit-button
- seeToast toast-success
- click sidebar-profile-settings-link
- click profile-signout-button
- see landing-page
- click homepage-login-link
- typeInto email-input [self.email]
- typeInto password-input [self.newPassword]
- click submit-button
- notSee login-form
- see sidebar-profile-settings-link
