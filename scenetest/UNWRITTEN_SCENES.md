# Unwritten scenes

Flows that have no scene yet. Each one was a stub scene that only logged in, so it passed without testing anything. They are listed here so the scene count in a report means scenes that assert something. Agreement between the client and the database belongs in inline `serverCheck`s on the collection, not in the scene.

## Profile

- **Learner updates their profile**: open profile settings, change the username or another field, and check that the change persisted.
- **Learner uploads an avatar image**: open the avatar editor, upload an image, and check that `avatar_path` is stored. This needs the storage service, which the scenetest job does not start.
- **Learner changes their email address**: open the email-change form, submit a new email, and check that a confirmation step starts.
- **Learner changes their password**: open the password-change form, submit a new password, and check that login works with it. Use a signed-out role and the `login` macro, because a password change ends the shared session (`docs/testing.md`).

## Social

- **Learner sends and cancels a friend request**: go to friend search, send two requests, check that both appear on `/friends`, cancel one, and check that it is gone.
- **Learner declines or removes a friend**: decline a pending request or remove a friend, and check that the relationship state updates.
- **Learner sends a recommendation message to a friend**: open the chat with a friend, send a phrase recommendation, and check that the message appears in the thread.
- **Learner sends a phrase request to a friend**: open request creation, send a request addressed to a friend, and check that the request exists.
