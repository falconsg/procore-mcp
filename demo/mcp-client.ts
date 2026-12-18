/** Connect the official MCP client to the real tool server, in memory. */
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { ToolCallLog } from '../src/log';
import { buildMcpServer } from '../src/mcp/server';
import type { DemoEnvironment } from './environment';

export async function connectClient({ services, jordan }: DemoEnvironment, log: (entry: ToolCallLog) => void = () => {}, person = jordan) {
  const server = buildMcpServer({
    procore: services.procoreFor(person),
    proposals: services.proposals,
    approvalsUrl: 'http://localhost:8788/approvals',
    person,
    rateLimit: async () => true,
    log,
  });
  const client = new Client({ name: 'demo', version: '1.0.0' });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  return {
    client,
    /** Call a tool and return its parsed JSON, or its error text. */
    async call(name: string, args: Record<string, unknown> = {}): Promise<{ data?: any; error?: string }> {
      const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      const text = result.content[0].text;
      return result.isError ? { error: text } : { data: JSON.parse(text) };
    },
  };
}
