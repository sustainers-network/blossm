import deps from "./deps.js";

// The two roles of a group, lowest first. A record holds them in this order.
const ROLES = ["GroupMember", "GroupAdmin"];
const exact = (roles) => ROLES.filter((id) => roles.includes(id));
const agree = (a, b) => exact(a).join() == exact(b).join();

// A root worked out from what it is the root of, as `account.register` works
// out an account's from its username: a copy, since a command's build holds
// only its own files. Shaped as a version 4 UUID, which is what a root is
// checked to be.
const rootFor = (parts) => {
  const hash = deps.createHash("sha256").update(JSON.stringify(parts)).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

const refuse = () => {
  throw deps.forbiddenError.message("This group isn't accessible.");
};

// A principal's roles are read by its root alone, so the root alone says
// whether two are the same: naming oneself with another service or network
// is still naming oneself.
const same = (a, b) => a.root == b.root;

// The one owner of who is in a group and what they hold in it.
// `group.add-principals`, `group.remove-principals`, `scene.register`,
// `key.create`, `key.revoke`, `challenge.answer` and `challenge.password`
// call it, and it is on no gateway. Nothing else writes a role in a group.
//
// What a principal is to hold in a group is a record of its own in the
// group's store, on a root worked out from the two, which nothing else works
// out. Each change writes the whole of what is to be held, numbered at the
// record's next number, and that number is its revision. With the records
// goes the group's whole list of admins, numbered at the group's next
// number, changed or not. All of it is one write: when any number is taken
// the change is refused (412) and nothing is written, so of two changes
// read from the same state one is written. Each record written is then
// written to its principal by `group.apply-principal`, before this answers.
// The principal keeps the highest revision it is sent, so writes that
// arrive late, twice or out of order end at the last record.
//
// `root` is the group and `options.operation` is what is asked:
//
// `add`, for the principals in `options.principals`: each holds the roles
// named as well as what it holds, and GroupMember always. Only an admin of
// the group may, from a network the group lets in. With no `root` a group
// is made, with the caller as its admin and the caller's network let in.
//
// `remove`, for those principals: with GroupAdmin named, that role goes;
// with no roles named, everything does. An admin removes anyone but
// themselves. A member removes only themselves.
//
// `set`, for those principals: each holds exactly the roles named. No one is
// asked for: its callers are commands that have decided already. With
// `options.network` named, a group that is not there is made on `root` with
// that network let in.
//
// `move`, from `options.from` to `options.to`: the second holds what both
// held, the first nothing, and the first's place among the admins is the
// second's. No one is asked for.
//
// Answers 202 once something was written, or once a record that had not
// reached its principal has, and with `receipt.group` when a group was
// made. Answers 204 when every record, its principal and what was asked
// agree already.
export default async ({
  root,
  context,
  options: { operation, principals = [], from, to, network } = {},
  aggregateFn,
  logEventsFn,
  commandFn,
}) => {
  if (!["add", "remove", "set", "move"].includes(operation))
    throw deps.badRequestError.message(
      "This is not something to ask of a group."
    );

  const change = async () => {
    const found =
      root || operation != "add"
        ? await aggregateFn(root, {
            notFoundThrows: !(operation == "set" && network),
          })
        : undefined;
    const group = {
      root: root || deps.uuid(),
      service: process.env.SERVICE,
      network: process.env.NETWORK,
    };
    // Read from the group, not from anyone's roles: the list changes in order
    // with the group, so someone who has just stepped down or been put out is
    // refused at once.
    const admins = found?.state.admins || [];

    // A principal's record as it is, and what it says is held.
    const read = async ({ root, service, network }) => {
      const slice = rootFor([
        "group.principal",
        group.network,
        group.service,
        group.root,
        root,
      ]);
      const record =
        found && (await aggregateFn(slice, { notFoundThrows: false }));
      return {
        principal: { root, service, network },
        slice,
        record,
        held: record?.state.roles || [],
      };
    };

    if (found && (operation == "add" || operation == "remove")) {
      if (!(found.state.networks || []).includes(context.network)) refuse();
      const admin = admins.includes(context.principal.root);
      if (operation == "add" && !admin) refuse();
      if (operation == "remove") {
        const self = (principal) => same(principal, context.principal);
        if (!admin && !(await read(context.principal)).held.length) refuse();
        // A member can leave. Only an admin changes anyone else.
        if (!admin && principals.some((principal) => !self(principal))) refuse();
        // An admin can't leave or step down on their own, so the admin who
        // acts is still one afterwards and the group is never left without.
        if (admin && principals.some(self))
          throw deps.forbiddenError.message(
            "Another admin has to remove you from this group."
          );
      }
    }

    // Each principal's record with what it is to hold next.
    let pairs;
    if (operation == "move") {
      const [source, destination] = same(from, to)
        ? []
        : await Promise.all([read(from), read(to)]);
      pairs = source
        ? [
            { ...source, next: [] },
            { ...destination, next: exact([...destination.held, ...source.held]) },
          ]
        : [];
    } else {
      let named = principals;
      if (operation == "add" && !found) {
        // A new group always starts with its creator as an admin, so it starts
        // with one.
        const own = principals.find((principal) =>
          same(principal, context.principal)
        );
        named = [
          { ...context.principal, roles: ["GroupAdmin", ...(own?.roles || [])] },
          ...principals.filter((principal) => principal != own),
        ];
      }
      pairs = await Promise.all(
        named.map(async (principal) => {
          const pair = await read(principal);
          const { roles } = principal;
          return {
            ...pair,
            next:
              operation == "set"
                ? exact(roles)
                : operation == "add"
                ? exact([...pair.held, "GroupMember", ...roles])
                : !roles
                ? []
                : roles.includes("GroupAdmin")
                ? pair.held.filter((id) => id != "GroupAdmin")
                : pair.held,
          };
        })
      );
    }

    // What a principal holds in the group as its own store has it.
    const effective = async ({ root }) => {
      const principal = await aggregateFn(root, {
        domain: "principal",
        notFoundThrows: false,
      });
      return (principal?.state.roles || [])
        .filter(
          ({ subject }) =>
            subject.root == group.root &&
            subject.domain == "group" &&
            subject.service == group.service &&
            subject.network == group.network
        )
        .map(({ id }) => id);
    };

    // A record that is to say something else is written. One that says it
    // already and has not reached its principal is sent there again. One that
    // has, while the principal holds something else, is written again at a
    // new revision.
    const writes = [];
    const unfinished = [];
    for (const pair of pairs) {
      const { record, held, next, principal } = pair;
      if (!agree(held, next)) writes.push(pair);
      else if (record && record.state.applied !== record.state.revision)
        unfinished.push({ slice: pair.slice, revision: record.state.revision });
      else if (!agree(await effective(principal), next)) writes.push(pair);
    }

    const written = writes.map(({ principal, slice, record, next }) => {
      const revision = record ? record.lastEventNumber + 1 : 0;
      return {
        slice,
        revision,
        event: {
          action: "set-principal-roles",
          root: slice,
          correctNumber: revision,
          payload: { group, principal, roles: next, revision },
        },
      };
    });

    if (written.length) {
      const listed = new Set(admins);
      for (const { principal, next } of writes)
        if (next.includes("GroupAdmin")) listed.add(principal.root);
        else listed.delete(principal.root);
      try {
        await logEventsFn([
          ...written.map(({ event }) => event),
          // Written with every change, the same list too: the change then takes
          // the group's next number, and one read before another change to the
          // group was written is refused.
          {
            action: "set-admins",
            root: group.root,
            correctNumber: found ? found.lastEventNumber + 1 : 0,
            payload: { admins: [...listed] },
          },
          // A new group lets in the network it was made from.
          ...(found
            ? []
            : [
                {
                  action: "add-networks",
                  root: group.root,
                  payload: { networks: [network || context.network] },
                },
              ]),
        ]);
      } catch (error) {
        // `set` and `move` are asked for as a step of work that is run by a
        // request and by a notice at one moment, and the two ask for the same
        // thing: the one that loses its number reads again, and finds it done
        // or does it. Each loss is another write that landed, so the tries
        // end. `add` and `remove` are refused: who may was read with the
        // number.
        if (error.statusCode != 412 || !["set", "move"].includes(operation))
          throw error;
        return;
      }
    }

    // Each record is written to its principal before this answers. The
    // record's own notice does the same, so a request that stops here is
    // finished without it, and asking again finds the record unfinished and
    // sends it again.
    await Promise.all(
      [...written, ...unfinished].map(({ slice, revision }) =>
        commandFn({
          domain: "group",
          name: "apply-principal",
          options: { slice, revision },
        })
      )
    );

    if (!written.length && !unfinished.length) return { statusCode: 204 };
    return {
      statusCode: 202,
      ...(!found && { response: { receipt: { group } } }),
    };
  };

  for (;;) {
    const result = await change();
    if (result) return result;
  }
};
