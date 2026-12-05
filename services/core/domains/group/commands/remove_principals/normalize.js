// A principal listed more than once is changed once. With roles named only
// those are taken; with none named for any listing, every role is.
export default async (payload) => ({
  principals: Object.values(
    payload.principals.reduce((byPrincipal, principal) => {
      // By root: that is what a principal's roles are read by.
      const key = principal.root;
      const seen = byPrincipal[key];
      const all = (seen && !seen.roles) || !principal.roles;
      return {
        ...byPrincipal,
        [key]: {
          root: principal.root,
          service: principal.service,
          network: principal.network,
          ...(!all && {
            roles: [
              ...new Set([...((seen && seen.roles) || []), ...principal.roles]),
            ],
          }),
        },
      };
    }, {})
  ),
});
