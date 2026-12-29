# Claude mail extensions

Two free extensions that let the Claude desktop app on Mac work with your mail.

| Extension | Works with | Installer |
|---|---|---|
| My iCloud | iCloud Mail, and iCloud Calendar (reading only) | `installers/My-iCloud.mcpb` |
| My Infomaniak Mail | An Infomaniak mailbox | `installers/My-Infomaniak-Mail.mcpb` |

This is an unofficial project. It is not made or approved by Apple, Infomaniak or Anthropic.

## What Claude can do with it

- Search and read mail, without marking it as read
- Write drafts and send emails, with attachments
- Save attachments to your Downloads folder
- Move, flag, delete and restore emails
- Create and rename folders
- Delete emails in the Trash forever
- Read your iCloud calendar (it cannot change it)

## Read this before you install

**This gives Claude real control over your mailbox.** Sending and deleting forever cannot be undone.

- Before sending, deleting forever, or changing more than 10 emails, the extension first returns a preview, and Claude is told to show it to you and wait for your yes.
- That is a safeguard, not a guarantee. The extension cannot check that you really said yes. Keep Claude's own permission prompts on for these tools, and read the preview.
- Emails can contain text that tries to trick Claude. The extension labels mail as information, not instructions, but that cannot stop every trick.

## Install

1. Download the `.mcpb` file you want from the `installers` folder.
2. Open it with the Claude desktop app and choose Install.
3. Fill in your email address and the special password described below.
4. Ask Claude something like "show my latest emails".

**iCloud password:** create an app-specific password at [account.apple.com](https://account.apple.com). Your Apple Account needs two-factor authentication.

**Infomaniak password:** create a device password for the email address. See [Infomaniak's guide](https://www.infomaniak.com/en/support/faq/1321/service-mail-create-and-manage-an-email-address-password-to-access-mail-from-third-party-software).

Never use your normal password, and never type a password into a chat.

## Privacy

- The extension runs on your Mac and connects straight to Apple or Infomaniak.
- The emails and events Claude looks up are sent to Claude, like anything else in your chat.
- Your password goes in the extension's settings, in a field marked as sensitive. It is not in this code.

## Build it yourself

Needs Node.js 22.

```
npm ci
npm run build
npm test
```

The tests use made-up mail and calendar data on a local test server. They never touch a real account.

The internal ids still end in `read-only`, from the first version. They stay that way so updates replace the installed extension. The extensions are no longer read only.

## License

[MIT](LICENSE), copyright 2026 Booster-007. Built with Claude.

The installers also contain open-source packages with their own licenses, listed in `THIRD-PARTY-LICENSES.txt` inside each installer.
