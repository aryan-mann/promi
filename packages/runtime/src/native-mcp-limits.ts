/**
 * Most tools one MCP server may bring. The model finds tools through tool search, not upfront, so
 * this only stops a broken server from sending an endless list.
 */
export const MAX_MCP_SOURCE_TOOLS = 10_000;
