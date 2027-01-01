import { api, button, dateTime, h, toast } from '/lib.js';

const size = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export default async function show(root) {
  const content = h('div');
  root.append(h('div', { class: 'row' }, h('h1', {}, 'Backups'), button('Back up now', async () => {
    try {
      const status = await api.post('/backups');
      draw(status);
      if (!status.problem) toast('Backup saved.');
    } catch (error) {
      await load();
      throw error;
    }
  }, { kind: 'primary' })), content);

  function draw({ folder, copyFolder, problem, everyMinutes, keep, backups }) {
    content.replaceChildren(
      h('section', { class: 'card' },
        problem && h('p', { class: 'form-error' }, problem),
        h('p', {}, 'Last backup: ', h('strong', {}, backups.length ? dateTime(backups[0].at) : 'none yet')),
        h('p', {}, `A backup is made every ${everyMinutes} minutes while the app is running. The newest ${keep.recent} are kept, and the last one of each day for ${keep.days} days.`),
        h('p', {}, `Folder on the cafe computer: ${folder}`),
        copyFolder
          ? h('p', {}, `Second folder: ${copyFolder}`)
          : h('p', {}, h('strong', {}, 'No second folder is set. '), 'If the cafe computer is lost or its disk breaks, these backups are lost too. The README explains how to add a USB drive.'),
        h('p', { class: 'muted' }, 'Backups contain salaries and ID numbers. Keep them as private as the cafe computer. Restoring is done on that computer, and the README has the steps.')),
      h('div', { class: 'table-scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Taken'), h('th', {}, 'File'), h('th', { class: 'number' }, 'Size'))),
        h('tbody', {}, backups.map(({ name, at, bytes }) => h('tr', {}, h('td', {}, dateTime(at)), h('td', {}, name), h('td', { class: 'number' }, size(bytes))))))),
    );
  }

  const load = async (options) => draw(await api.get('/backups', options));
  await load();
  const timer = setInterval(() => load({ background: true }).catch(() => {}), 60_000);
  return () => clearInterval(timer);
}
