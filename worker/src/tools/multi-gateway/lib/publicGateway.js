/** The aggregator's row fields that `GET /gateways` passes on as they are. */
const PUBLIC_FIELDS = [
  "mac",
  "public_key",
  "region",
  "connected",
  "connected_seconds",
  "last_uplink_seconds_ago",
  "uplink_count",
  "downlink_count",
  "latitude",
  "longitude",
  "altitude",
];

/**
 * One gateway as anyone may read it. The aggregator's row is written for its
 * operator and includes network addresses, which never leave the worker. So
 * this picks what goes out rather than what stays in: a field the aggregator
 * adds later is private until it is listed here.
 *
 * `duplicate_sources` (other senders using this gateway's MAC, present only
 * when there are any) keeps how often and how recently each was seen, which is
 * what the page's warning needs.
 */
export function publicGateway(row) {
  const gateway = {};
  for (const field of PUBLIC_FIELDS) {
    if (field in row) gateway[field] = row[field];
  }
  if (row.duplicate_sources?.length > 0) {
    gateway.duplicate_sources = row.duplicate_sources.map(({ count, seconds_ago }) => ({
      count,
      seconds_ago,
    }));
  }
  return gateway;
}
