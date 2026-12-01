// OMP supplies the settings registry and session scope when it loads the extension.
declare module "@oh-my-pi/pi-coding-agent/config/settings" {
  export function findScopedSettings(cwd: string): object | undefined;
}

declare module "@oh-my-pi/pi-coding-agent/config/registry" {
  export function lookup(id: "todo.backend"): { override(scope: object, id: string): void } | undefined;
}
