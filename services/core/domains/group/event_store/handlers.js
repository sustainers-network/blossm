import difference from "@blossm/array-difference";

export default {
  // Who runs the group, by principal root: the whole list, as
  // `group.change-principals` writes it with every change to who is in the
  // group. The group's own commands read it, because it changes in order
  // with the group.
  "set-admins": (state, { admins }) => ({ ...state, admins }),
  // On a root worked out from the group and one principal: everything that
  // principal is to hold in the group, and the revision this is, which is
  // the event's own number on that root.
  "set-principal-roles": (state, { group, principal, roles, revision }) => ({
    ...state,
    group,
    principal,
    roles,
    revision,
  }),
  // On the same root: that revision is written to the principal. A later
  // one that is written first stays the one named.
  "complete-principal-roles": (state, { revision }) => ({
    ...state,
    applied: Math.max(state.applied ?? -1, revision),
  }),
  // LEGACY-ADMINS-BEGIN
  // Who runs the group, by principal root. Everyone's roles, an admin's
  // included, are kept on each principal; this list is what the group's own
  // commands read, because it changes in order with the group.
  "add-admins": (state, payload) => ({
    ...state,
    admins: (state.admins || []).concat(
      difference(payload.admins, state.admins || [])
    ),
  }),
  // The first gives its place to the second, if it has one to give. Decided
  // here, in the group's own order, so a place lost a moment ago is not
  // handed on.
  "replace-admins": (state, { admins: [from, to] }) =>
    (state.admins || []).includes(from)
      ? {
          ...state,
          admins: [
            ...new Set(state.admins.map((admin) => (admin == from ? to : admin))),
          ],
        }
      : state,
  "remove-admins": (state, payload) => ({
    ...state,
    admins: difference(state.admins || [], payload.admins),
  }),
  // LEGACY-ADMINS-END
  "add-networks": (state, payload) => {
    state.networks = state.networks || [];
    return {
      ...state,
      ...payload,
      networks: state.networks.concat(
        difference(payload.networks, state.networks)
      ),
    };
  },
  "remove-networks": (state, payload) => ({
      ...state,
      ...payload,
      networks: difference(state.networks || [], payload.networks),
    })
};
