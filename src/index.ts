import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openDatabase, resolveDbPath } from './db/connection.js';
import { resolveCallerContext } from './domain/auth.js';
import { createEmergencyAssistanceMcpServer } from './mcp/server.js';

interface CliOptions {
  staffId?: string;
  dbPath?: string;
  strictStartup: boolean;
}

function parseCliArgs(argv: string[]): CliOptions {
  let staffId: string | undefined;
  let dbPath: string | undefined;
  let strictStartup = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--staff-id' && i + 1 < argv.length) {
      staffId = argv[i + 1];
      i += 1;
    } else if (arg === '--db' && i + 1 < argv.length) {
      dbPath = argv[i + 1];
      i += 1;
    } else if (arg === '--strict-startup') {
      strictStartup = true;
    }
  }

  return {
    staffId: staffId ?? process.env.BRIDGE_STAFF_ID,
    dbPath,
    strictStartup,
  };
}

async function main(): Promise<void> {
  const options = parseCliArgs(process.argv.slice(2));
  const resolvedDbPath = resolveDbPath(options.dbPath);
  const db = openDatabase(resolvedDbPath);

  if (options.strictStartup) {
    const caller = resolveCallerContext(db, options.staffId);
    console.error(
      JSON.stringify({
        level: 'info',
        event: 'server_starting',
        staff_id: caller.staffId,
        role: caller.role,
        nonprofit_id: caller.nonprofitId,
        db_path: resolvedDbPath,
      })
    );
  } else {
    try {
      const caller = resolveCallerContext(db, options.staffId);
      console.error(
        JSON.stringify({
          level: 'info',
          event: 'server_starting',
          staff_id: caller.staffId,
          role: caller.role,
          nonprofit_id: caller.nonprofitId,
          db_path: resolvedDbPath,
        })
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'warn',
          event: 'server_starting_unauthenticated',
          reason: err instanceof Error ? err.message : 'Unknown auth error',
          db_path: resolvedDbPath,
        })
      );
    }
  }

  const mcpServer = createEmergencyAssistanceMcpServer({
    db,
    staffId: options.staffId,
  });

  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);

  const shutdown = async () => {
    try {
      await mcpServer.close();
    } finally {
      db.close();
      process.exit(0);
    }
  };

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      level: 'error',
      event: 'server_fatal',
      message: err instanceof Error ? err.message : String(err),
    })
  );
  process.exit(1);
});
