export default async (payload) => ({
  subject: {
    root: payload.subject.root,
    domain: payload.subject.domain,
    service: payload.subject.service,
    network: payload.subject.network,
  },
});
