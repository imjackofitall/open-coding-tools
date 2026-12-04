declare module "bun:ffi" {
  export function dlopen(path: string, symbols: { fcntl: { args: ["i32", "i32", "i32"]; returns: "i32" } }): {
    symbols: { fcntl(fd: number, command: number, flags: number): number };
    close(): void;
  };
}
