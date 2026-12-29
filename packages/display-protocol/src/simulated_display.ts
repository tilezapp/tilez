import { PROTOCOL_VERSION, encodeMessage, parseHubMessage, type DisplayInfo, type DisplayMessage, type HubMessage, type TouchPhase } from './messages.ts';
import { decodePictureFrame, type PictureFrame } from './pictures.ts';

// A display that is not there (docs/specs/displays.md §8): it speaks the protocol over a WebSocket as
// a board does, keeps what the hub says and the pictures it sends, and says each picture drawn at
// once. For the hub's tests, in Node or a browser (the standard WebSocket).

/** A simulated display's own: an id of its own, a board named `sim`, the 4B's screen. */
export const SIMULATED_DISPLAY: DisplayInfo = { id: 'simulated0001', board: 'sim', firmware: '0.0.0', width: 720, height: 720, formats: ['qoi', 'jpeg'] };

type HubMessageOf<T extends HubMessage['type']> = Extract<HubMessage, { type: T }>;

export class SimulatedDisplay {
    /** Every message the hub sent, in order. */
    readonly messages: HubMessage[] = [];
    /** Every picture the hub sent, in order; each was said drawn at once. */
    readonly pictures: PictureFrame[] = [];
    readonly #socket: WebSocket;
    readonly #read = new Set<HubMessage>();
    readonly #waiting: { type: HubMessage['type']; resolve: (message: HubMessage) => void }[] = [];
    readonly #closed: Promise<number>;

    private constructor(socket: WebSocket) {
        this.#socket = socket;
        this.#closed = new Promise((resolve) => socket.addEventListener('close', (event) => resolve(event.code), { once: true }));
        socket.addEventListener('message', (event) => this.#receive(event.data));
    }

    /** Connects to the hub's display endpoint, `ws://<hub>/display`. */
    static connect(url: string) : Promise<SimulatedDisplay> {
        return new Promise((resolve, reject) => {
            const socket = new WebSocket(url);

            socket.binaryType = 'arraybuffer';
            socket.addEventListener('open', () => resolve(new SimulatedDisplay(socket)), { once: true });
            socket.addEventListener('error', () => reject(new Error(`a simulated display could not reach ${url}`)), { once: true });
        });
    }

    hello(token?: string, display: DisplayInfo = SIMULATED_DISPLAY) : void {
        this.send({ type: 'hello', protocol: PROTOCOL_VERSION, display, ...(token === undefined ? {} : { token }) });
    }

    join(pin?: string) : void {
        this.send({ type: 'join', ...(pin === undefined ? {} : { pin }) });
    }

    touch(phase: TouchPhase, x: number, y: number) : void {
        this.send({ type: 'touch', phase, x, y });
    }

    /** Any message, also one the protocol does not have (a test of the hub's reading); a text as it is. */
    send(message: DisplayMessage | string) : void {
        this.#socket.send(typeof message === 'string' ? message : encodeMessage(message));
    }

    /** The first message of `type` not read yet, waiting up to `timeoutMs` for one. */
    next<T extends HubMessage['type']>(type: T, timeoutMs = 5000) : Promise<HubMessageOf<T>> {
        const unread = this.messages.find((message) => message.type === type && !this.#read.has(message));

        if (unread) {
            this.#read.add(unread);

            return Promise.resolve(unread as HubMessageOf<T>);
        }

        return new Promise((resolve, reject) => {
            const waiter = { type, resolve: (message: HubMessage) => resolve(message as HubMessageOf<T>) };
            const timer = setTimeout(() => {
                this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
                reject(new Error(`no ${type} from the hub within ${timeoutMs} ms; it said: ${this.messages.map((message) => message.type).join(', ') || 'nothing'}`));
            }, timeoutMs);

            this.#waiting.push({ type, resolve: (message) => {
                clearTimeout(timer);
                waiter.resolve(message);
            } });
        });
    }

    /** The close code, once the hub closed the connection. */
    closed() : Promise<number> {
        return this.#closed;
    }

    close() : void {
        this.#socket.close();
    }

    #receive(data: unknown) : void {
        if (data instanceof ArrayBuffer) {
            const decoded = decodePictureFrame(new Uint8Array(data));

            if (decoded.ok) {
                this.pictures.push(decoded.message);
                this.send({ type: 'drawn', picture: decoded.message.id });
            }

            return;
        }

        const parsed = parseHubMessage(String(data));

        if (!parsed.ok) {
            return;
        }

        this.messages.push(parsed.message);

        const index = this.#waiting.findIndex((waiter) => waiter.type === parsed.message.type);

        if (index >= 0) {
            const [waiter] = this.#waiting.splice(index, 1);

            this.#read.add(parsed.message);
            waiter?.resolve(parsed.message);
        }
    }
}
