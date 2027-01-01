export const pageSource: string;
export function isSafeOrigin(origin: string): boolean;
export function background(api: object, send: (m: Message) => void): {
  findTabs(m: Message): Promise<void>;
  start(m: Message): Promise<void>;
  fill(m: Message): void;
  end(id: string): Promise<void> | undefined;
  pageConnected(port: object): void;
  loading(value: boolean): void;
  close(): Promise<void[]>;
};
export type Message = Record<string, any>;
