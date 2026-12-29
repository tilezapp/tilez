import { WebSocketServer } from 'ws';
import type { ServiceModule } from '../../src/service/http_service.ts';

// A WebSocket endpoint that only accepts, asking the bridge's permission: a stand-in for a server's
// own (tilez-hub's bridge) in the tests of the checks every upgrade goes through.

export const SOCKET_PATH = '/socket';

export function createSocketModule() : ServiceModule {
    const server = new WebSocketServer({ noServer: true });

    return {
        name: 'socket',
        upgrades: {
            [SOCKET_PATH]: {
                permission: 'bridge',
                connect({ request, socket, head }) {
                    server.handleUpgrade(request, socket, head, () => {});
                },
            },
        },
        close() {
            server.close();
        },
    };
}
