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
