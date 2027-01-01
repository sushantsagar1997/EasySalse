export default {
  name: 'settings',
  permissions: { 'settings.manage': ['owner'] },
  screens: [{ id: 'settings', title: 'Settings', permission: 'settings.manage', script: '/screens/settings.js', order: 840 }],
  routes(api, { settings }) {
    api.get('/', 'settings.manage', () => ({ settings: settings.list() }));
    api.put('/:key', 'settings.manage', (req) => settings.set(req.user, req.params.key, req.body?.value));
  },
};
