/** Notify explicit login/switch completion, discarding delayed notices for a previous account. */

import { t } from '../i18n';
import { auth } from '../auth/session';
import { accountTeamName } from '../store/account-groups';
import { showToast } from '../ui/toast';
import { hostKeyOf } from './accounts';
import type { AuthSession } from '../types';

let generation = 0;
export async function showAccountNotice(
  session: AuthSession,
  action: 'login' | 'switch',
): Promise<void> {
  const run = ++generation;
  const team = await accountTeamName(session.serverUrl).catch(() =>
    hostKeyOf(session.serverUrl),
  );
  const current = auth.current();
  if (
    run !== generation ||
    current?.serverUrl !== session.serverUrl ||
    current.userId !== session.userId
  )
    return;
  const user =
    session.userName.trim() || session.userEmail?.trim() || session.userId;
  showToast(
    t(action === 'login' ? 'c7.loginNotice' : 'c7.switchNotice', {
      user,
      team,
    }),
  );
}
