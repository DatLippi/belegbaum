// Dictionary of the acceptance page for team invitations (public/js/views/invite.js).
import { registerMessages } from '../admin.js';

registerMessages('invite', {
  de: {
    'title': 'Einladung ins Team',
    'text': 'Sie wurden in das Team von „{company}“ eingeladen (Rolle: {role}).',
    'hint': 'Nehmen Sie die Einladung nur an, wenn Sie sie erwartet haben. Ihre bisherigen Firmen bleiben unverändert.',
    'accept': 'Einladung annehmen',
    'later': 'Nicht jetzt',
    'to_app': 'Zur Anwendung',
    'accepted': 'Sie sind jetzt Mitglied von „{company}“.',
    'register_intro': 'Für diese Adresse gibt es noch kein Konto. Legen Sie es hier mit einem eigenen Passwort an; danach sind Sie Mitglied des Teams.',
    'password': 'Passwort (mindestens 8 Zeichen)',
    'register_submit': 'Konto anlegen und beitreten',
    'have_account': 'Ich habe schon ein Konto – anmelden',
  },
  en: {
    'title': 'Team invitation',
    'text': 'You have been invited to the team of “{company}” (role: {role}).',
    'hint': 'Only accept the invitation if you expected it. Your existing companies remain unchanged.',
    'accept': 'Accept invitation',
    'later': 'Not now',
    'to_app': 'Go to the app',
    'accepted': 'You are now a member of “{company}”.',
    'register_intro': 'There is no account for this address yet. Create it here with your own password; you will then be a member of the team.',
    'password': 'Password (at least 8 characters)',
    'register_submit': 'Create account and join',
    'have_account': 'I already have an account – sign in',
  },
});
