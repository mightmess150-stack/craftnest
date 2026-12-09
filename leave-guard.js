/**
 * The one in-app "leave anyway?" dialog.
 *
 * The router asks `confirmLeaveAsync()` before a click or the browser's Back
 * takes a server panel away while files are unsaved or transfers are running.
 * Mounted once at the app root, this hands it a `useConfirm` prompter so the
 * question is asked in the storefront's own modal instead of `window.confirm`.
 *
 * The words follow the move. Back with unsaved edits in the file editor does
 * not leave the page. It closes the editor, so the dialog asks the editor's
 * own "Discard unsaved changes?", the same question its close button asks.
 */
import { h } from '../vendor/preact.mjs';
import { useEffect } from '../vendor/hooks.mjs';
import htm from '../vendor/htm.mjs';
import { useT } from '../lib/i18n.js';
import { setLeavePrompter } from '../lib/leave-guards.js';
import { useConfirm } from './ui.js';

const html = htm.bind(h);

export function LeaveGuardHost() {
  const t = useT('server');
  const { confirm, modal } = useConfirm();

  useEffect(
    () =>
      setLeavePrompter((context) => {
        const closingEditor = context?.reason === 'editor' && !context?.leavingPanel;
        if (closingEditor) {
          return confirm({
            title: t('fileView.unsavedTitle'),
            body: html`<p>${t('fileView.unsavedChangesConfirm')}</p>`,
            confirmLabel: t('fileView.discardChanges'),
            cancelLabel: t('fileView.keepEditing'),
            danger: true,
          });
        }
        return confirm({
          title: t('leaveGuard.title'),
          body: html`<p>${t('leaveGuard.body')}</p>`,
          confirmLabel: t('leaveGuard.leave'),
          cancelLabel: t('leaveGuard.stay'),
          danger: true,
        });
      }),
    [confirm, t],
  );

  return modal;
}
