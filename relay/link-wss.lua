-- One binary WebSocket carries one TDP2 byte stream. Only the coordinator
-- authenticates devices and pairs connections, including native TCP peers.
if ngx.var.scheme ~= "https" or ngx.req.get_method() ~= "GET"
    or ngx.var.http_origin or ngx.var.http_sec_websocket_protocol then
    return ngx.exit(404)
end

local ws = require("resty.websocket.server"):new {
    timeout = 310000, max_payload_len = 65536,
}
if not ws then return ngx.exit(400) end

local link = ngx.socket.tcp()
link:settimeouts(3000, 15000, 310000)
if not link:connect("127.0.0.1", 8082) then
    return ws:send_close(1011)
end

-- A pong and a data frame must never write to the same socket concurrently.
local writer = require("ngx.semaphore").new(1)
local function send(method, data)
    if not writer:wait(15) then return false end
    local ok = method(ws, data)
    writer:post()
    return ok
end

local upstream = ngx.thread.spawn(function()
    while true do
        local data, kind, err = ws:recv_frame()
        if not data or kind == "close" then return 1000 end
        if kind == "binary" and not err then
            if #data > 0 and not link:send(data) then return 1011 end
        elseif kind == "ping" then
            if not send(ws.send_pong, data) then return 1011 end
        elseif kind ~= "pong" then
            return 1003
        end
    end
end)
local downstream = ngx.thread.spawn(function()
    while true do
        local data = link:receiveany(32768)
        if not data then return 1000 end
        if not send(ws.send_binary, data) then return 1011 end
    end
end)
local ok, code = ngx.thread.wait(upstream, downstream)
-- Killing a pending cosocket read can close that socket immediately.
if not ws.fatal then send(ws.send_close, ok and code or 1011) end
ngx.thread.kill(upstream)
ngx.thread.kill(downstream)
link:close()
