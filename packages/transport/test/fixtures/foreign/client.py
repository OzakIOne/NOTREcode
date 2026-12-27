"""A caller in another language: notrecode operations over HTTP, from the Python standard library.

Everything it knows about the server comes from what the server publishes about itself: `operations.contracts` names
each operation, its kind, its JSON Schemas (draft 2020-12) and its compatibility fingerprint. A caller written anywhere
rebuilds that fingerprint from the served schemas — the first 16 hex characters of the SHA-256 of the canonical JSON of
`{id, kind, input, output[, error][, repeats]}` without help texts, the same hash `@notrecode/transport` computes — so it can tell whether the contract
it was written against still holds, and refuses to send a call when it does not. That refusal is the caller's job: the
server decodes with the operation's own Schema and never learns which contract the caller remembers.

Ported from `poc/interop/src/python/notrecode_client.py` (the prototype, kept as evidence). No third-party package;
`python3 -I` (no site packages, no working directory on `sys.path`) runs it.

    python3 -I client.py --base-url http://127.0.0.1:PORT [--expect threads.create=0123456789abcdef]

The bearer token comes from `NOTRECODE_FOREIGN_TOKEN`. One JSON report on stdout; a case that refuses is data, not an
error, so the exit code stays 0. An unexpected failure prints its traceback on stderr and exits non-zero.
"""

import argparse
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.request

_TYPES = {
    "object": lambda value: isinstance(value, dict),
    "array": lambda value: isinstance(value, list),
    "string": lambda value: isinstance(value, str),
    "integer": lambda value: isinstance(value, int) and not isinstance(value, bool),
    "number": lambda value: isinstance(value, (int, float)) and not isinstance(value, bool),
    "boolean": lambda value: isinstance(value, bool),
    "null": lambda value: value is None,
}


def validate(schema, value, root=None, path="$"):
    """The subset of JSON Schema 2020-12 that Effect emits for plain data contracts."""
    root = schema if root is None else root
    errors = []

    def fail(message):
        errors.append(f"{path}: {message}")

    if schema is True or schema == {}:
        return errors
    if schema is False:
        return [f"{path}: no value allowed"]
    if "$ref" in schema:
        name = schema["$ref"].removeprefix("#/$defs/")
        errors += validate(root["$defs"][name], value, root, path)
    if "type" in schema:
        types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(_TYPES[kind](value) for kind in types):
            return errors + [f"{path}: expected {'|'.join(types)}, got {type(value).__name__}"]
    if "enum" in schema and value not in schema["enum"]:
        fail(f"expected one of {schema['enum']}")
    if "const" in schema and value != schema["const"]:
        fail(f"expected {schema['const']!r}")
    if isinstance(value, str):
        if len(value) < schema.get("minLength", 0):
            fail(f"shorter than {schema['minLength']}")
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            fail(f"longer than {schema['maxLength']}")
        if "pattern" in schema and re.search(schema["pattern"], value) is None:
            fail(f"does not match {schema['pattern']}")
    if _TYPES["number"](value):
        if "minimum" in schema and value < schema["minimum"]:
            fail(f"below {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            fail(f"above {schema['maximum']}")
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            errors += validate(schema["items"], item, root, f"{path}[{index}]")
    if isinstance(value, dict):
        properties = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                fail(f"missing required {key!r}")
        for key, item in value.items():
            if key in properties:
                errors += validate(properties[key], item, root, f"{path}.{key}")
            elif schema.get("additionalProperties") is False:
                fail(f"unexpected property {key!r}")
    for keyword, needed in (("anyOf", lambda count: count >= 1), ("oneOf", lambda count: count == 1)):
        if keyword in schema:
            passing = sum(1 for branch in schema[keyword] if not validate(branch, value, root, path))
            if not needed(passing):
                fail(f"{keyword} matched {passing} branches")
    for branch in schema.get("allOf", []):
        errors += validate(branch, value, root, path)
    return errors


def without_help(schema):
    """A schema without its help texts. A field somebody called `description` stays: only the keyword goes."""
    if isinstance(schema, list):
        return [without_help(item) for item in schema]
    if not isinstance(schema, dict):
        return schema
    kept = {}
    for key, value in schema.items():
        if key in ("title", "description", "examples"):
            continue
        if key in ("enum", "const", "default", "required"):
            kept[key] = value
        elif key in ("properties", "patternProperties", "$defs"):
            kept[key] = {name: without_help(inner) for name, inner in value.items()}
        else:
            kept[key] = without_help(value)
    # The text of a reference is an `allOf` member of its own, which goes with it.
    if "allOf" in kept:
        members = [member for member in kept.pop("allOf") if member != {}]
        if len(members) == 1 and not kept:
            return members[0]
        if members:
            kept["allOf"] = members
    return kept


def fingerprint(contract):
    """The compatibility key, rebuilt from what the server served rather than trusted from its `fingerprint` field."""
    parts = {"id": contract["id"], "kind": contract["kind"]}
    parts.update({key: without_help(contract[key]) for key in ("input", "output", "error") if key in contract})
    if "repeats" in contract:
        parts["repeats"] = contract["repeats"]
    # The server hashes the same canonical JSON (`JSON.stringify`): no spaces, and no ASCII escaping of non-ASCII text.
    text = json.dumps(parts, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


class Refused(Exception):
    """The caller did not send the call: its own contract or input disagrees with the server's."""


class Failed(Exception):
    """The server answered a call with an error status."""

    def __init__(self, status, error):
        super().__init__(f"{status} {error.get('_tag')}: {error.get('reason') or error.get('message')}")
        self.status = status
        self.error = error


class Client:
    def __init__(self, base_url):
        self.base_url = base_url.rstrip("/")
        self.contracts = {}

    def request(self, path, body, token):
        headers = {"content-type": "application/json"}
        if token is not None:
            headers["authorization"] = f"Bearer {token}"
        request = urllib.request.Request(
            self.base_url + path,
            data=json.dumps(body).encode("utf-8"),
            method="POST",
            headers=headers,
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.loads(response.read())
        except urllib.error.HTTPError as error:
            raise Failed(error.code, json.loads(error.read())) from None

    def describe(self, operation_ids, token):
        """The describe document `notre ops describe` prints, over HTTP."""
        document = self.request("/invoke/operations.contracts", {"ids": operation_ids}, token)
        if document.get("manifestVersion") != 1 or document.get("encoding") != "effect-canonical-json":
            raise Refused(f"unsupported manifest {document.get('manifestVersion')}/{document.get('encoding')}")
        for contract in document["operations"]:
            self.contracts[contract["id"]] = contract
        missing = sorted(set(operation_ids) - set(self.contracts))
        if missing:
            raise Refused(f"the server does not describe {missing}")
        return document

    def call(self, operation_id, payload, token, expect=None):
        contract = self.contracts[operation_id]
        if expect is not None and contract["fingerprint"] != expect:
            raise Refused(
                f"{operation_id}: this caller's contract (fingerprint {expect}) differs from the server's "
                f"({contract['fingerprint']}); the call was not sent"
            )
        problems = validate(contract["input"], payload)
        if problems:
            raise Refused(f"{operation_id} input: {'; '.join(problems)}")
        try:
            output = self.request(f"/invoke/{operation_id}", payload, token)
        except Failed as failure:
            raise
        problems = validate(contract["output"], output)
        if problems:
            raise Refused(f"{operation_id} output: {'; '.join(problems)}")
        return output


def main(args):
    token = os.environ.get("NOTRECODE_FOREIGN_TOKEN")
    expected = {}
    for pair in args.expect:
        operation_id, _, value = pair.partition("=")
        expected[operation_id] = value

    client = Client(args.base_url)
    report = {"contracts": {}}

    # What the server says it runs, and whether the fingerprint it publishes is the one its own schemas hash to.
    client.describe(["threads.list", "threads.create"], token)
    for operation_id, contract in client.contracts.items():
        derived = fingerprint(contract)
        report["contracts"][operation_id] = {
            "served": contract["fingerprint"],
            "derived": derived,
            "agrees": derived == contract["fingerprint"],
            "kind": contract["kind"],
        }
    listed = client.contracts["threads.list"]["input"]
    report["described"] = {"id": "threads.list", "properties": sorted(listed.get("properties", {}))}

    # A read, with the token the server was configured with.
    read = client.call("threads.list", {}, token)
    report["read"] = {"threads": len(read["threads"]), "next": read["next"]}

    # A write with no token: the server refuses it before anything else.
    try:
        client.call("threads.create", {"title": "no token"}, None)
        report["refused"] = {"refused": False}
    except Failed as failure:
        report["refused"] = {"refused": True, "status": failure.status, "error": failure.error}

    # The same write as a caller whose remembered contract drifted: it refuses instead of sending.
    drifted = expected.get("threads.create", "0000000000000000")
    try:
        client.call("threads.create", {"title": "drifted"}, token, expect=drifted)
        report["drift"] = {"refused": False}
    except Refused as refusal:
        report["drift"] = {
            "refused": True,
            "expected": drifted,
            "served": client.contracts["threads.create"]["fingerprint"],
            "message": str(refusal),
        }

    # Nothing was written in either case, so the list is where it started.
    listed_after = client.call("threads.list", {}, token)
    report["after"] = {"threads": len(listed_after["threads"])}
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Call notrecode operations over HTTP from Python.")
    parser.add_argument("--base-url", required=True, help="the address `notre serve` printed")
    parser.add_argument(
        "--expect",
        action="append",
        default=[],
        metavar="OPERATION=FINGERPRINT",
        help="the contract fingerprint this caller remembers; a mismatch refuses the call",
    )
    print(json.dumps(main(parser.parse_args()), sort_keys=True))
