import deps from "./deps.js";

const rule = "set-principal-roles.group.core";

// Writes to a principal what the group's record of it says it holds in the
// group. `group.change-principals` calls it for each record it writes,
// before it answers, and it is on no gateway.
//
// It is run because a `set-principal-roles` event was saved: by that call,
// and by the event's notice until the work is stored as done.
// `operation.source` is the stored event and `operation.id` its hash.
// Everything written is taken from that event, so a second run writes the
// same. The principal store keeps the highest revision it is sent for a
// group, so a run that comes late, or after a later record's, changes
// nothing.
//
// A call names the record in `options`: `slice`, the root it is on, and
// `revision`, its number there. It is answered once that event's work is
// stored as done, whoever did it.
export default async ({
  operation,
  options: { slice, revision } = {},
  logEventsFn,
}) => {
  if (!operation) {
    if (typeof slice != "string" || !slice || !Number.isInteger(revision))
      throw deps.badRequestError.message(
        "This is not a record of a principal's roles in a group."
      );
    return {
      afterCommit: { rule, event: { root: slice, number: revision } },
      statusCode: 204,
    };
  }

  const { id, source } = operation;
  const { group, principal, roles } = source.payload;
  const subject = {
    root: group.root,
    domain: "group",
    service: group.service,
    network: group.network,
  };

  await logEventsFn(
    [
      {
        domain: "principal",
        service: process.env.SERVICE,
        action: "set-group-roles",
        root: principal.root,
        payload: {
          subject,
          // In the shape the principal store keeps a role in.
          roles: roles.map((id) => ({ id, subject })),
          revision: source.payload.revision,
        },
      },
    ],
    { step: "principal-roles" }
  );

  return {
    events: [
      {
        action: "complete-principal-roles",
        root: source.headers.root,
        // Not numbered: the next record can be written to this root while
        // this work runs. The step keeps it once all the same.
        // References only.
        payload: { source: id, revision: source.payload.revision },
      },
    ],
  };
};
