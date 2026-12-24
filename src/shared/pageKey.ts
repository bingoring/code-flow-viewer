/** R373: the header in which the screen proves that its page came from this server. */
export const PAGE_KEY_HEADER = "x-cfv-page";
/** R373: the same in a query, for the event stream: a browser's EventSource sends no header of its own. */
export const PAGE_KEY_QUERY = "page";
/** R373: the query in which /open hands the key to the page. The page takes it out of its address at once. */
export const PAGE_KEY_HANDOVER = "k";
