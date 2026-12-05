import difference from "@blossm/array-difference";

export default {
  // A record only: who is in a group is kept on each principal.
  "remove-principals": (state) => state,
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
