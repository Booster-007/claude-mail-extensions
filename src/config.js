// Values come from the Claude app's extension settings. Unfilled optional fields can arrive as "${user_config.x}".
const get = (k) => { const v = (process.env[k] || '').trim(); return v.startsWith('${') ? '' : v; };
// Set at build time: which account type this copy of the extension reads.
export const infomaniak = __PROVIDER__ === 'infomaniak';
export const provider = infomaniak
  ? { id: 'infomaniak-mail-read-only', name: 'Infomaniak Mail', host: 'mail.infomaniak.com', smtp: { host: 'mail.infomaniak.com', port: 465, secure: true }, secretKey: 'INFOMANIAK_PASSWORD',
      refused: 'Infomaniak refused the sign-in. Check the full email address and the device password in this extension\'s settings. Do not paste the password into the chat.' }
  : { id: 'icloud-read-only', name: 'iCloud Mail', host: 'imap.mail.me.com', smtp: { host: 'smtp.mail.me.com', port: 587, secure: false, requireTLS: true }, secretKey: 'ICLOUD_PASSWORD',
      refused: 'Apple refused the sign-in. Check the Apple Account email and the app-specific password in this extension\'s settings. Do not paste the password into the chat.' };
export function account() {
  if (infomaniak) {
    const user = get('INFOMANIAK_EMAIL'), pass = get('INFOMANIAK_PASSWORD');
    if (!user || !pass) throw new Error('Fill in the email address and device password in this extension\'s settings. Do not type them in the chat.');
    return { user, pass, mailUser: user, senderName: get('MAIL_SENDER_NAME') };
  }
  const user = get('ICLOUD_APPLE_ACCOUNT'), pass = get('ICLOUD_PASSWORD');
  if (!user || !pass) throw new Error('Fill in the Apple Account email and app-specific password in this extension\'s settings. Do not type them in the chat.');
  return { user, pass, mailUser: get('ICLOUD_MAIL_ADDRESS') || user, senderName: get('MAIL_SENDER_NAME') };
}
// Test-only overrides: the installed extension's manifest never sets these.
export const testImapPort = Number(process.env.ICLOUD_TEST_IMAP_PORT) || 0;
export const testSmtpPort = Number(process.env.ICLOUD_TEST_SMTP_PORT) || 0;
export const caldavUrl = process.env.ICLOUD_TEST_CALDAV_URL || 'https://caldav.icloud.com';
