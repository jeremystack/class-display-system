#!/usr/bin/env python3
"""CO-001 契约交叉一致性校验（只读，无网络、无生产写操作）。

校验：错误码注册表、REST 端点目录、MQTT type 注册表、JSON Schema、
规范文档覆盖率与明文凭据。任一失败即退出码 1。
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS = ROOT / "schemas"
DOCS = ROOT / "docs"

failures: list[str] = []


def check(condition: bool, message: str) -> None:
    if not condition:
        failures.append(message)


def load(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        failures.append(f"{path.relative_to(ROOT)}: 无法解析 JSON: {exc}")
        return None


errors = load(SCHEMAS / "errors.json")
endpoints = load(SCHEMAS / "rest.endpoints.json")
types = load(SCHEMAS / "mqtt.types.json")
cmd_schema = load(SCHEMAS / "mqtt.cmd.schema.json")

rest_codes = {item["code"] for item in errors["rest"]}
mqtt_codes = {item["code"] for item in errors["mqtt"]} | {0}
rest_by_code = {item["code"]: item for item in errors["rest"]}

# 1. 注册表结构与唯一性
check(len(rest_codes) == len(errors["rest"]), "errors.json: REST code 重复")
check(len(mqtt_codes) - 1 == len(errors["mqtt"]), "errors.json: MQTT code 重复")
check(
    all(100 <= item["http"] <= 599 for item in errors["rest"]),
    "errors.json: 存在非法 HTTP 状态",
)
check(
    all(item["rest"] in rest_codes for item in errors["mqtt"]),
    "errors.json: MQTT → REST 映射引用了不存在的码",
)
check(
    all(isinstance(item["retryAfter"], bool) for item in errors["rest"]),
    "errors.json: retryAfter 必须为布尔值",
)

endpoint_keys = [(e["method"], e["path"]) for e in endpoints["endpoints"]]
check(len(endpoint_keys) == len(set(endpoint_keys)), "rest.endpoints.json: 端点重复")
check(len(endpoint_keys) == 74, f"rest.endpoints.json: 端点数应为 74，实为 {len(endpoint_keys)}")
check(
    all(e["status"] in endpoints["statusValues"] for e in endpoints["endpoints"]),
    "rest.endpoints.json: status 值非法",
)
check(
    all(e["auth"] in endpoints["authSchemes"] for e in endpoints["endpoints"]),
    "rest.endpoints.json: auth 值非法",
)

type_names = [t["type"] for t in types["types"]]
check(len(type_names) == len(set(type_names)), "mqtt.types.json: type 重复")
check(len(type_names) == 24, f"mqtt.types.json: type 数应为 24，实为 {len(type_names)}")
check(
    all(
        {"direction", "topic", "qos", "retain", "rest", "idempotency", "ackCodes"} <= set(t)
        for t in types["types"]
    ),
    "mqtt.types.json: type 缺少必填字段",
)

# 2. 端点错误码引用
for endpoint in endpoints["endpoints"]:
    for code in endpoint["errors"]:
        check(
            code in rest_codes,
            f"{endpoint['method']} {endpoint['path']}: 引用了不存在的 REST 码 {code}",
        )

# 3. MQTT ack 码引用
for item in types["types"]:
    for code in item["ackCodes"]:
        check(code in mqtt_codes, f"{item['type']}: 引用了不存在的 MQTT ack 码 {code}")

# 4. 每个 type 有可解析的 REST 入口
def normalize(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "{}", path)


endpoint_signatures = {
    (method, normalize(path)) for method, path in endpoint_keys
}
for item in types["types"]:
    parts = item["rest"].split(" ", 1)
    ok = len(parts) == 2 and (parts[0], normalize(parts[1])) in endpoint_signatures
    check(ok, f"{item['type']}: REST 入口 '{item['rest']}' 在端点目录中不存在")

# 5. 下行 cmd type 全部进 cmd schema 枚举
cmd_enum = set(cmd_schema["properties"]["type"]["enum"])
for item in types["types"]:
    if item["direction"] == "down" and item["topic"] == "cmd":
        check(item["type"] in cmd_enum, f"{item['type']}: 未登记进 mqtt.cmd.schema.json 枚举")

# 6. JSON Schema 文件均为 draft-07 且结构合法
schema_files = sorted(SCHEMAS.glob("*.schema.json"))
check(len(schema_files) >= 9, f"JSON Schema 数量不足：{len(schema_files)}")
for path in schema_files:
    document = load(path)
    if document is None:
        continue
    check(
        document.get("$schema") == "http://json-schema.org/draft-07/schema#",
        f"{path.name}: 不是 draft-07",
    )
    check(document.get("type") == "object", f"{path.name}: 根类型应为 object")

# 7. 错误码文档覆盖
mapping_doc = (DOCS / "统一错误码映射.md").read_text(encoding="utf-8")
for code in sorted(rest_codes):
    check(f"| {code} |" in mapping_doc, f"统一错误码映射.md 缺少 REST 码 {code}")
for code in sorted(mqtt_codes - {0}):
    check(f"| {code} |" in mapping_doc, f"统一错误码映射.md 缺少 MQTT 码 {code}")

# 8. 实时协议文档覆盖新增契约
protocol_doc = (DOCS / "契约-实时协议-V2.3.md").read_text(encoding="utf-8")
for token in (
    "article.step", "device.hello", "cast.undo", "player.error",
    "subPage", "subCount", "src", "pageMap", "scene_snapshot", "srvSig", "dev/sig",
):
    check(token in protocol_doc, f"契约-实时协议-V2.3.md 缺少关键字 {token}")

# 8.1 Worker 实现守卫：74 端点全部有 handler，且未退回 4113 占位
handler_dir = ROOT / "worker" / "handlers"
handler_keys: set[str] = set()
for path in handler_dir.glob("*.ts"):
    handler_keys.update(re.findall(r"'([A-Z]+ /[^']+)'", path.read_text(encoding="utf-8")))
catalog_keys = {(e["method"], e["path"]) for e in endpoints["endpoints"]}
missing_handlers = sorted(f"{method} {path}" for method, path in catalog_keys if f"{method} {path}" not in handler_keys)
check(not missing_handlers, f"worker/handlers 缺少端点实现: {missing_handlers[:5]}")
worker_index = (ROOT / "worker" / "index.ts").read_text(encoding="utf-8")
check("restResponse(4113" not in worker_index, "worker/index.ts 仍返回 4113 占位响应")
check("export async function queue" in worker_index, "worker/index.ts 未导出 Queue 消费入口")
check("export async function scheduled" in worker_index, "worker/index.ts 未导出 Cron 入口")
wrangler = (ROOT / "wrangler.toml").read_text(encoding="utf-8")
check("[[queues.consumers]]" in wrangler, "wrangler.toml 缺少 outbox Queue 消费者")
check("[triggers]" in wrangler, "wrangler.toml 缺少对账 Cron")

# 9. 明文凭据扫描（排除依赖/构建/临时目录）
skip_dirs = {".git", "node_modules", "dist", "tmp", ".workbuddy"}
needles = (
    "classDisplay/classDisplay",
    "EMQX_PASSWORD=classDisplay",
    "R2_SECRET_ACCESS_KEY=classDisplay",
    "JWT_ACCESS_SECRET=classDisplay",
    "CONTROL_CODE_PEPPER=classDisplay",
)
for current, dirs, files in os.walk(ROOT):
    dirs[:] = [d for d in dirs if d not in skip_dirs]
    for name in files:
        path = Path(current) / name
        if path == Path(__file__).resolve():
            continue  # 扫描器自身包含检测用的字面量
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        for needle in needles:
            check(needle not in text, f"{path.relative_to(ROOT)}: 检出明文凭据 {needle}")

if failures:
    print(f"CONTRACTS_FAIL ({len(failures)})")
    for item in failures:
        print(f"  - {item}")
    sys.exit(1)

print("CONTRACTS_OK")
print(f"  rest_codes={len(rest_codes)} mqtt_codes={len(mqtt_codes) - 1}")
print(f"  endpoints={len(endpoint_keys)} types={len(type_names)} schemas={len(schema_files)}")
print("  docs_coverage=ok plaintext_credentials=none")
