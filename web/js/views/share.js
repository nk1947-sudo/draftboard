import { api, session } from '../api.js';
import { ROLE_LABEL, button, confirmDialog, el, guard, iconButton, initials, openDialog, toast } from '../ui.js';

const roleSelect = (value, label, onChange) => {
  const select = el(
    'select',
    { class: 'input', attrs: { 'aria-label': label }, onChange },
    new Option('Can view', 'viewer'),
    new Option('Can edit', 'editor'),
  );
  select.value = value;
  return select;
};

/**
 * Sharing dialog. The owner can invite by email, change roles, remove people, revoke pending
 * invitations and transfer ownership. Everyone else sees who has access and can remove themselves.
 * Resolves when closed, with { left: true } if the user removed their own access.
 */
export async function openShareDialog(docId) {
  let doc = await api(`/documents/${docId}`);
  const isOwner = doc.role === 'owner';
  const path = `/documents/${docId}`;

  return openDialog(
    isOwner ? `Share "${doc.title}"` : `People with access to "${doc.title}"`,
    (close) => {
      const people = el('ul', { class: 'people', attrs: { 'aria-label': 'People with access' } });
      const error = el('p', { class: 'form-error', hidden: true, attrs: { role: 'alert' } });
      const refresh = async () => {
        doc = await api(path);
        render();
      };
      const act = (fn) =>
        guard(async (...args) => {
          error.hidden = true;
          await fn(...args);
          await refresh();
        });

      function render() {
        people.replaceChildren(
          ...doc.collaborators.map((p) => {
            const isSelf = p.id === session.user.id;
            const controls = [];
            if (p.role === 'owner' || !isOwner)
              controls.push(el('span', { class: `badge ${p.role}`, text: ROLE_LABEL[p.role] }));
            else {
              controls.push(
                roleSelect(
                  p.role,
                  `Access level for ${p.name}`,
                  act((e) => api(`${path}/shares`, { method: 'PUT', body: { email: p.email, role: e.target.value } })),
                ),
                button('Make owner', {
                  variant: 'ghost',
                  onClick: act(async () => {
                    const ok = await confirmDialog({
                      title: 'Transfer ownership?',
                      message: `${p.name} will become the owner of "${doc.title}" and control who has access. You will keep edit access.`,
                      confirmLabel: 'Transfer ownership',
                    });
                    if (!ok) return;
                    await api(`${path}/transfer`, { method: 'POST', body: { userId: p.id } });
                    toast(`${p.name} is now the owner.`);
                    close({ transferred: true });
                  }),
                }),
                iconButton('close', `Remove ${p.name}`, {
                  onClick: act(() => api(`${path}/shares/${p.id}`, { method: 'DELETE' })),
                }),
              );
            }
            return el(
              'li',
              {},
              el('span', { class: 'avatar', text: initials(p.name) }),
              el(
                'span',
                { class: 'who' },
                el('span', { text: isSelf ? `${p.name} (you)` : p.name }),
                p.email && el('span', { class: 'hint', text: p.email }),
              ),
              ...controls,
            );
          }),
          ...(doc.invitations || []).map((inv) =>
            el(
              'li',
              {},
              el('span', { class: 'avatar', text: '?' }),
              el(
                'span',
                { class: 'who' },
                el('span', { text: inv.email }),
                el('span', {
                  class: 'hint',
                  text: `Invited, no account yet. Will ${inv.role === 'editor' ? 'be able to edit' : 'have view access'} after signing up.`,
                }),
              ),
              iconButton('close', `Revoke invitation for ${inv.email}`, {
                onClick: act(() => api(`${path}/invitations/${encodeURIComponent(inv.email)}`, { method: 'DELETE' })),
              }),
            ),
          ),
        );
      }
      render();

      const email = el('input', {
        class: 'input',
        type: 'email',
        placeholder: 'name@example.com',
        required: true,
        attrs: { 'aria-label': 'Email address to share with', autocomplete: 'off' },
      });
      const role = roleSelect('viewer', 'Access level for the new person');
      role.style.width = 'auto';
      const form =
        isOwner &&
        el(
          'form',
          {
            class: 'row wrap',
            onSubmit: async (e) => {
              e.preventDefault();
              error.hidden = true;
              try {
                const result = await api(`${path}/shares`, {
                  method: 'PUT',
                  body: { email: email.value, role: role.value },
                });
                toast(
                  result.type === 'invitation'
                    ? `Invitation saved for ${result.email}. They get access when they sign up.`
                    : `Shared with ${result.name}.`,
                );
                email.value = '';
                await refresh();
              } catch (err) {
                error.textContent = err.message;
                error.hidden = false;
              }
            },
          },
          el('div', { class: 'spacer', style: 'min-width: 12rem' }, email),
          role,
          button('Share', { variant: 'primary', type: 'submit' }),
        );

      return [
        el('div', { class: 'dialog-body' }, form, error, people),
        el(
          'div',
          { class: 'dialog-foot' },
          button('Copy link', {
            iconName: 'copy',
            onClick: guard(async () => {
              await navigator.clipboard.writeText(`${location.origin}/#/d/${docId}`);
              toast('Link copied. Only people with access can open it.');
            }),
          }),
          !isOwner &&
            button('Remove me', {
              variant: 'danger',
              onClick: guard(async () => {
                const ok = await confirmDialog({
                  title: 'Remove your access?',
                  message: `You will no longer be able to open "${doc.title}".`,
                  confirmLabel: 'Remove me',
                  danger: true,
                });
                if (!ok) return;
                await api(`${path}/shares/me`, { method: 'DELETE' });
                close({ left: true });
              }),
            }),
          el('span', { class: 'spacer' }),
          button('Done', { variant: 'primary', onClick: () => close() }),
        ),
      ];
    },
    { wide: true },
  );
}
