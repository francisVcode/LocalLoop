# How we work on LocalLoop

## Branches
- `main` always works and is the version we demo. Nobody commits to it directly.
- Each task gets its own branch from `main`, named `feature/short-name` (new work), `fix/short-name` (bug fixes), or `docs/short-name` (documents).

## Day-to-day steps
1. Update: switch to `main` and pull.
2. Create your branch: `git switch -c feature/short-name`
3. Make small changes and commit often.
4. Run `npm test` (and `npm run test:e2e` if you changed the page) on a freshly seeded database.
5. Push your branch and open a Pull Request on GitHub.
6. A teammate reviews it. After approval, merge it into `main`.
7. Pull `main` again before starting the next task.

## Commit messages
Write a short sentence that starts with a verb, for example:
- `Add review box to the Requests screen`
- `Fix low-stock alert when stock reaches zero`
- `Update README with setup steps`

## Never commit
- `.env` (it holds the database password and the token secret)
- `node_modules/`
- Passwords or keys of any kind

## Database changes
If you change a table, update `database/schema.sql` and `database/sample_data.sql`, and tell the group, because everyone has to re-import the database.
