export const ROLES = ['owner', 'manager', 'cashier'];

/** Who may do what. Nothing is allowed unless it is declared here or by a module. */
export function createPermissions() {
  const rules = new Map();
  return {
    declare(permission, roles) {
      if (rules.has(permission)) throw new Error(`Permission declared twice: ${permission}`);
      if (!roles.length || roles.some((role) => !ROLES.includes(role))) throw new Error(`Bad roles for ${permission}`);
      rules.set(permission, roles);
    },
    has: (permission) => rules.has(permission),
    allows: (user, permission) => rules.get(permission)?.includes(user.role) ?? false,
    forRole: (role) => [...rules].filter(([, roles]) => roles.includes(role)).map(([permission]) => permission),
  };
}
