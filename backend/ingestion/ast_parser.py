from dataclasses import dataclass, field
from pathlib import Path
from tree_sitter import Node, Parser
from tree_sitter_language_pack import get_parser


EXTENSION_TO_LANG: dict[str, str] = {
    ".py": "python",
    ".c": "c",
    ".h": "c",
    ".cpp": "cpp",
    ".cc": "cpp",
    ".cxx": "cpp",
    ".hpp": "cpp",
    ".hh": "cpp",
    ".go": "go",
    ".java": "java",
    ".js": "javascript",
    ".jsx": "javascript",
    ".mjs": "javascript",
    ".ts": "typescript",
    ".tsx": "tsx",
}

FUNCTION_NODE_TYPES = {
    "function_definition",
    "function_declaration",
    "method_declaration",
    "method_definition",
    "constructor_declaration",
    "arrow_function",
}

TYPE_NODE_TYPES = {
    "class_definition",
    "class_declaration",
    "struct_specifier",
    "interface_declaration",
    "enum_specifier",
    "enum_declaration",
    "type_spec",
    "type_alias_declaration",
}

CALL_NODE_TYPES = {
    "call",
    "call_expression",
    "method_invocation",
    "object_creation_expression",
    "new_expression",
}


@dataclass
class CodeSymbol:
    id: str
    name: str
    kind: str  # "function" | "type"
    language: str
    file_path: str
    start_line: int
    end_line: int
    source: str
    calls: list[str] = field(default_factory=list)
    is_react_component: bool = False


class PolyglotASTExtractor:
    def __init__(self) -> None:
        self._parsers: dict[str, Parser] = {}

    def _get_parser(self, lang: str) -> Parser:
        if lang not in self._parsers:
            self._parsers[lang] = get_parser(lang)
        return self._parsers[lang]

    def detect_language(self, file_path: Path) -> str | None:
        return EXTENSION_TO_LANG.get(file_path.suffix.lower())

    def extract_file(self, file_path: Path, repo_root: Path) -> list[CodeSymbol]:
        lang = self.detect_language(file_path)
        if not lang:
            return []

        parser = self._get_parser(lang)
        raw_bytes = file_path.read_bytes()
        tree = parser.parse(raw_bytes)
        rel_path = str(file_path.relative_to(repo_root))
        symbols: list[CodeSymbol] = []

        self._walk(tree.root_node, raw_bytes, lang, rel_path, symbols)
        return symbols

    def _walk(
        self,
        node: Node,
        src: bytes,
        lang: str,
        rel_path: str,
        symbols: list[CodeSymbol],
    ) -> None:
        if node.type in FUNCTION_NODE_TYPES or node.type in TYPE_NODE_TYPES:
            name = self._extract_symbol_name(node, src)
            if name:
                kind = "function" if node.type in FUNCTION_NODE_TYPES else "type"
                start_line = node.start_point[0] + 1
                end_line = node.end_point[0] + 1
                source = src[node.start_byte : node.end_byte].decode("utf-8", errors="ignore")
                calls = self._extract_calls(node, src)
                is_react = lang in ("javascript", "tsx") and kind == "function" and self._contains_jsx(node)

                symbols.append(
                    CodeSymbol(
                        id=f"{rel_path}:{name}:{start_line}",
                        name=name,
                        kind=kind,
                        language=lang,
                        file_path=rel_path,
                        start_line=start_line,
                        end_line=end_line,
                        source=source,
                        calls=calls,
                        is_react_component=is_react,
                    )
                )

        for child in node.children:
            self._walk(child, src, lang, rel_path, symbols)

    def _extract_symbol_name(self, node: Node, src: bytes) -> str | None:
        # Most grammars expose a direct `name` child field
        name_node = node.child_by_field_name("name")
        if name_node is not None:
            return src[name_node.start_byte : name_node.end_byte].decode("utf-8", errors="ignore")

        # C / C++ declarators often nest identifiers inside `declarator`
        if node.type == "function_definition":
            decl = node.child_by_field_name("declarator")
            ident = self._find_first_identifier(decl, src)
            if ident:
                return ident

        # Named variable binding for JS/TS arrow functions: `const Foo = () => ...`
        if node.type == "arrow_function" and node.parent is not None:
            if node.parent.type == "variable_declarator":
                var_name = node.parent.child_by_field_name("name")
                if var_name is not None:
                    return src[var_name.start_byte : var_name.end_byte].decode(
                        "utf-8", errors="ignore"
                    )

        return None

    def _find_first_identifier(self, node: Node | None, src: bytes) -> str | None:
        if node is None:
            return None
        if node.type in ("identifier", "field_identifier", "type_identifier"):
            return src[node.start_byte : node.end_byte].decode("utf-8", errors="ignore")
        for child in node.children:
            found = self._find_first_identifier(child, src)
            if found:
                return found
        return None

    def _extract_calls(self, node: Node, src: bytes) -> list[str]:
        callees: list[str] = []

        def visit(n: Node) -> None:
            if n.type in CALL_NODE_TYPES:
                fn_node = (
                    n.child_by_field_name("function")
                    or n.child_by_field_name("name")
                    or n.child_by_field_name("type")
                )
                target = fn_node if fn_node is not None else n
                text = src[target.start_byte : target.end_byte].decode("utf-8", errors="ignore")
                callee = text.split("(")[0].split(".")[-1].split("::")[-1].strip()
                if callee:
                    callees.append(callee)
            for c in n.children:
                visit(c)

        visit(node)
        return list(dict.fromkeys(callees))

    def _contains_jsx(self, node: Node) -> bool:
        stack = list(node.children)
        while stack:
            curr = stack.pop()
            if curr.type in ("jsx_element", "jsx_self_closing_element", "jsx_fragment"):
                return True
            stack.extend(curr.children)
        return False