import difference from "@blossm/array-difference";

const same = (a, b) =>
  a.root == b.root &&
  a.domain == b.domain &&
  a.service == b.service &&
  a.network == b.network;

// Roles in a group are written whole by `set-group-roles` below and by
// nothing else: an addition or removal that names a group changes nothing
// there, so no writer can go around a group's revision.
const notOfGroups = ({ roles = [], ...payload }) => ({
  ...payload,
  roles: roles.filter((role) => role.subject?.domain != "group"),
});

export default {
  // Everything a principal holds in one group, as `group.apply-principal`
  // writes it for the group's own record of that principal. `revision` is
  // that record's: a lower one than the last written for the group changes
  // nothing, so a write that arrives late or twice cannot bring back what a
  // later one took away. The same revision is written again as it is. The
  // revision is kept when nothing is held, for the same reason.
  "set-group-roles": (state, { subject, roles, revision }) => {
    const revisions = state.groupRoleRevisions || [];
    const last = revisions.find((kept) => same(kept.subject, subject));
    if (last && revision < last.revision) return state;
    return {
      ...state,
      roles: [
        ...(state.roles || []).filter((role) => !same(role.subject, subject)),
        ...roles
          .filter((role) => same(role.subject, subject))
          .map(({ id }) => ({ id, subject })),
      ],
      groupRoleRevisions: [
        ...revisions.filter((kept) => kept != last),
        { subject, revision },
      ],
    };
  },
  "add-roles": (state, sent) => {
    const payload = notOfGroups(sent);
    state.roles = state.roles || [];
    return {
      ...state,
      ...payload,
      roles: state.roles.concat(
        difference(
          payload.roles.map(
            (role) =>
              `${role.id}:${role.subject.root}:${role.subject.domain}:${role.subject.service}:${role.subject.network}`
          ),
          state.roles.map(
            (role) =>
              `${role.id}:${role.subject.root}:${role.subject.domain}:${role.subject.service}:${role.subject.network}`
          )
        ).map((stringRole) => {
          const [id, root, domain, service, network] = stringRole.split(":");
          return {
            id,
            subject: {
              root,
              domain,
              service,
              network,
            },
          };
        })
      ),
    };
  },
  "remove-roles": (state, sent) => {
    const payload = notOfGroups(sent);
    return {
      ...state,
      ...payload,
      roles: difference(
        state.roles
          ? state.roles.map(
              (role) =>
                `${role.id}:${role.subject.root}:${role.subject.domain}:${role.subject.service}:${role.subject.network}`
            )
          : [],
        payload.roles.map(
          (role) =>
            `${role.id}:${role.subject.root}:${role.subject.domain}:${role.subject.service}:${role.subject.network}`
        )
      ).map((stringRole) => {
        const [id, root, domain, service, network] = stringRole.split(":");
        return {
          id,
          subject: {
            root,
            domain,
            service,
            network,
          },
        };
      }),
    };
  },
  "set-subject": (state, payload) => ({
    ...state,
    ...payload
  })
};
