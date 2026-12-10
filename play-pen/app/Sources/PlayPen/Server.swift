import Foundation
import Network
import PlayPenCore

/// MCP's streamable HTTP transport on the loopback address: each POST carries one JSON-RPC message and gets one JSON
/// reply. Mount it with `o2ctl mcp mount play-pen --url http://127.0.0.1:7357/mcp`.
final class Server: @unchecked Sendable {
    private let listener: NWListener
    private let host: PaneHost
    private let queue = DispatchQueue(label: "play-pen.mcp")

    init(port: UInt16, host: PaneHost) throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
        listener = try NWListener(using: params)
        self.host = host
        listener.newConnectionHandler = { [weak self] conn in self?.accept(conn) }
        listener.start(queue: queue)
    }

    private func accept(_ conn: NWConnection) {
        conn.start(queue: queue)
        read(conn, Data())
    }

    private func read(_ conn: NWConnection, _ buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] chunk, _, done, error in
            guard let self, error == nil else { conn.cancel(); return }
            var data = buffer
            if let chunk { data.append(chunk) }
            switch HTTP.parse(data) {
            case .incomplete where !done: self.read(conn, data)
            case .incomplete: conn.cancel()
            case .request(let method, let path, let body, let rest):
                Task {
                    let response = await self.respond(method, path, body)
                    conn.send(content: response, completion: .contentProcessed { _ in
                        if rest.isEmpty && done { conn.cancel() } else { self.read(conn, rest) }
                    })
                }
            }
        }
    }

    private func respond(_ method: String, _ path: String, _ body: Data) async -> Data {
        guard path == "/mcp" else { return HTTP.response(404, Data("Not found".utf8)) }
        guard method == "POST" else { return HTTP.response(405, Data()) }
        guard let reply = await MCP.handle(body, host: host) else { return HTTP.response(202, Data()) }
        return HTTP.response(200, reply, type: "application/json")
    }
}

/// Just enough HTTP/1.1 for one local client: a request line, headers, and a Content-Length body.
enum HTTP {
    enum Parsed { case incomplete, request(String, String, Data, Data) }

    static func parse(_ data: Data) -> Parsed {
        guard let end = data.range(of: Data("\r\n\r\n".utf8)) else { return .incomplete }
        let head = String(decoding: data[data.startIndex..<end.lowerBound], as: UTF8.self).split(separator: "\r\n")
        let line = head.first?.split(separator: " ") ?? []
        guard line.count >= 2 else { return .incomplete }
        let length = head.dropFirst().compactMap { h -> Int? in
            let kv = h.split(separator: ":", maxSplits: 1)
            return kv.count == 2 && kv[0].lowercased() == "content-length" ? Int(kv[1].trimmingCharacters(in: .whitespaces)) : nil
        }.first ?? 0
        guard data.distance(from: end.upperBound, to: data.endIndex) >= length else { return .incomplete }
        let bodyEnd = data.index(end.upperBound, offsetBy: length)
        return .request(String(line[0]), String(line[1]), Data(data[end.upperBound..<bodyEnd]), Data(data[bodyEnd...]))
    }

    static func response(_ status: Int, _ body: Data, type: String = "text/plain") -> Data {
        let reason = [200: "OK", 202: "Accepted", 404: "Not Found", 405: "Method Not Allowed"][status] ?? "OK"
        var out = Data("HTTP/1.1 \(status) \(reason)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\n\r\n".utf8)
        out.append(body)
        return out
    }
}
