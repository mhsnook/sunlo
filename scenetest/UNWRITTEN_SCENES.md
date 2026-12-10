# Unwritten scenes

Flows that have no scene yet. Each one was a stub scene that only logged in, so it passed without testing anything. They are listed here so the scene count in a report means scenes that assert something. Agreement between the client and the database belongs in inline `serverCheck`s on the collection, not in the scene.

## Profile

- **Learner uploads an avatar image**: open the avatar editor, upload an image, and check that `avatar_path` is stored. This needs the storage service, which the scenetest job does not start.
