import {isValidAtUri} from '@atproto/syntax'

/**
 * The most URIs an activity list link carries. Like the notifications activity
 * list, this keeps web paths under the 16 KiB limit of the load balancer in
 * front of bsky.app.
 */
export const MAX_ACTIVITY_LIST_URIS = 150

/** Link to the activity list screen, which shows the given records as cards. */
export function makeActivityListLink(uris: string[]) {
  return `/atmosphere/activity?uris=${encodeURIComponent(toList(uris))}`
}

function toList(uris: string[]) {
  return uris.slice(0, MAX_ACTIVITY_LIST_URIS).join(',')
}

/** Valid URIs from a link, or the decoding error for a visible invalid-link message. */
export function parseActivityListUris(uris: string) {
  let decoded: string
  try {
    decoded = decodeURIComponent(uris)
  } catch (error) {
    if (!(error instanceof URIError)) throw error
    return error
  }
  return decoded.split(',').filter(isValidAtUri)
}
