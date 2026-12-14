# Board access use cases

Progress uses passkeys only — there are no passwords. The board at `/board` is open to read; editing requires the owner's passkey session.

| Use case | What happens |
| --- | --- |
| Read the board | Open `/board` (or **Open editor** on the landing page). The board loads for everyone without signing in. |
| Edit the board | The first passkey account created on the deployment is the board owner. Sign in with a passkey on **My Ideas**, then open the board to create, edit, delete, and reorder items. |
| Sign in when a write is rejected | A visitor without the owner session who attempts a write stays on the board; the write is not saved until they sign in with a passkey on **My Ideas** and return. |
| Read-only visitors | Other signed-in passkey accounts and anonymous visitors can read the board but not change it. |

Passkey sessions apply to one browser and deployment origin. An expired session or a different device requires signing in again.

API clients authenticate writes with the owner's passkey session cookie. API writes require an `Origin` matching the deployment origin. Reads are open.

## Passkey access for My Ideas

Open **My Ideas** to browse the open ideas list. Anyone can add an idea without signing in; it joins at the bottom. The first passkey account created on the origin owns the board and can edit, delete, and move ideas; other accounts and visitors can request a donation-based move, which the owner confirms.