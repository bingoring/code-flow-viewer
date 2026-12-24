/** R373: the header in which the screen proves that its page came from this server. */
export const PAGE_KEY_HEADER = "x-cfv-page";
/** R373: the same in a query, for the event stream: a browser's EventSource sends no header of its own. */
export const PAGE_KEY_QUERY = "page";
/** R373: the name of the meta tag in which /open hands the key to the page. It is never in an address: a browser keeps those in its history. */
export const PAGE_KEY_META = "cfv-page-key";
