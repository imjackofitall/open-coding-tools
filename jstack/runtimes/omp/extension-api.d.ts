// omp supplies this API at runtime; jstack does not install the host package.
declare module "@oh-my-pi/pi-coding-agent" {
	export interface ExtensionAPI {
		on(event: "tool_call", handler: (event: { toolName: string; input?: Record<string, unknown> }) => Promise<{ block: true; reason: string } | void>): void;
	}
}
