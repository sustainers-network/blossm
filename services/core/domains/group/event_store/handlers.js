import difference from "@blossm/array-difference";

export default {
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
