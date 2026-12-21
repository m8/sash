import { registerExtensionLanguage, type ExtensionLanguageSpec } from "./languages";

/**
 * Monarch grammars for languages that Monaco does not ship: TOML, CMake, Make, LaTeX, diff, Zig, Nix, CUDA, assembly.
 * To add a language, add one `add({...})` call. Returns a function that removes them again.
 */
export function registerExtraLanguages(): () => void {
  const undo: Array<() => void> = [];
  const add = (spec: ExtensionLanguageSpec) => undo.push(registerExtensionLanguage(spec));
  add({
    id: "toml",
    label: "TOML",
    extensions: [".toml"],
    filenames: ["Cargo.lock", "poetry.lock", "uv.lock"],
    configuration: {
      comments: { lineComment: "#" },
      brackets: [
        ["{", "}"],
        ["[", "]"],
      ],
    },
    grammar: {
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/\[\[[^\]]+\]\]/, "type.identifier"],
          [/\[[^\]]+\]/, "type.identifier"],
          [/"""/, "string", "@mlString"],
          [/'''/, "string", "@mlLitString"],
          [/"([^"\\]|\\.)*"/, "string"],
          [/'[^']*'/, "string"],
          [/\b(true|false)\b/, "keyword"],
          [/\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?/, "number"],
          [/[+-]?(?:0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/, "number"],
          [/[A-Za-z0-9_-]+(?=\s*=)/, "attribute.name"],
          [/[=,.{}[\]]/, "delimiter"],
        ],
        mlString: [
          [/"""/, "string", "@pop"],
          [/[^"\\]+|\\.|"/, "string"],
        ],
        mlLitString: [
          [/'''/, "string", "@pop"],
          [/[^']+|'/, "string"],
        ],
      },
    },
  });

  add({
    id: "cmake",
    label: "CMake",
    extensions: [".cmake"],
    filenames: ["CMakeLists.txt"],
    configuration: {
      comments: { lineComment: "#" },
      brackets: [["(", ")"]],
    },
    grammar: {
      ignoreCase: true,
      keywords: [
        "if", "elseif", "else", "endif", "foreach", "endforeach", "while", "endwhile",
        "function", "endfunction", "macro", "endmacro", "return", "break", "continue",
        "set", "unset", "option", "project", "cmake_minimum_required", "enable_language",
        "add_executable", "add_library", "add_subdirectory", "add_custom_command", "add_custom_target",
        "target_link_libraries", "target_include_directories", "target_compile_options",
        "target_compile_definitions", "target_compile_features", "set_target_properties",
        "find_package", "find_library", "find_path", "include", "install", "message",
        "list", "string", "file", "configure_file", "execute_process",
      ],
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/\$\{[^}]+\}/, "variable"],
          [/\$ENV\{[^}]+\}/, "variable"],
          [/\$<[^>]+>/, "type.identifier"],
          [/"([^"\\]|\\.)*"/, "string"],
          [/\b(PUBLIC|PRIVATE|INTERFACE|STATIC|SHARED|OBJECT|REQUIRED|QUIET|ON|OFF|TRUE|FALSE|AND|OR|NOT|STREQUAL|MATCHES|EXISTS|DEFINED)\b/, "type.identifier"],
          [/[a-zA-Z_]\w*(?=\s*\()/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
          [/\b\d+(\.\d+)*\b/, "number"],
          [/[()]/, "@brackets"],
        ],
      },
    },
  });

  add({
    id: "makefile",
    label: "Makefile",
    extensions: [".mk", ".mak"],
    filenames: ["Makefile", "GNUmakefile", "BSDmakefile"],
    configuration: {
      comments: { lineComment: "#" },
    },
    grammar: {
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/^\s*(?:include|-include|ifdef|ifndef|ifeq|ifneq|else|endif|define|endef|export|unexport|override|vpath)\b/, "keyword"],
          [/^\.PHONY\b/, "keyword"],
          [/^[^\s:#=][^:=]*(?=\s*:(?!=))/, "type.identifier"],
          [/^[A-Za-z_][A-Za-z0-9_-]*(?=\s*(?::=|\+=|\?=|!=|=))/, "attribute.name"],
          [/\$\([^)]+\)|\$\{[^}]+\}|\$[@<^?*+%]/, "variable"],
          [/"([^"\\]|\\.)*"/, "string"],
          [/'[^']*'/, "string"],
        ],
      },
    },
  });

  add({
    id: "latex",
    label: "LaTeX",
    extensions: [".tex", ".sty", ".cls", ".ltx", ".bib"],
    configuration: {
      comments: { lineComment: "%" },
      brackets: [
        ["{", "}"],
        ["[", "]"],
        ["(", ")"],
      ],
    },
    grammar: {
      tokenizer: {
        root: [
          [/(^|[^\\])%.*$/, "comment"],
          [/\\(?:begin|end)\s*\{[^}]+\}/, "type.identifier"],
          [/\\[a-zA-Z@]+\*?/, "keyword"],
          [/\\[^a-zA-Z\s]/, "keyword"],
          [/@[a-zA-Z]+\s*(?=\{)/, "type.identifier"],
          [/\$\$/, "string", "@displayMath"],
          [/\$/, "string", "@inlineMath"],
          [/[{}[\]]/, "@brackets"],
        ],
        inlineMath: [
          [/\$/, "string", "@pop"],
          [/\\[a-zA-Z]+/, "type.identifier"],
          [/[^$\\]+/, "string"],
        ],
        displayMath: [
          [/\$\$/, "string", "@pop"],
          [/\\[a-zA-Z]+/, "type.identifier"],
          [/[^$\\]+|\$/, "string"],
        ],
      },
    },
  });

  add({
    id: "diff",
    label: "Diff",
    extensions: [".diff", ".patch"],
    grammar: {
      tokenizer: {
        root: [
          [/^(?:diff --git|index |new file|deleted file|---|\+\+\+).*$/, "keyword"],
          [/^@@.*@@.*$/, "type.identifier"],
          [/^\+.*$/, "string"],
          [/^-.*$/, "invalid"],
        ],
      },
    },
  });

  add({
    id: "zig",
    label: "Zig",
    extensions: [".zig", ".zon"],
    configuration: {
      comments: { lineComment: "//" },
      brackets: [
        ["{", "}"],
        ["[", "]"],
        ["(", ")"],
      ],
    },
    grammar: {
      keywords: [
        "addrspace", "align", "allowzero", "and", "anyframe", "anytype", "asm", "async",
        "await", "break", "callconv", "catch", "comptime", "const", "continue", "defer",
        "else", "enum", "errdefer", "error", "export", "extern", "fn", "for", "if",
        "inline", "noalias", "noinline", "nosuspend", "opaque", "or", "orelse", "packed",
        "pub", "resume", "return", "linksection", "struct", "suspend", "switch", "test",
        "threadlocal", "try", "union", "unreachable", "var", "volatile", "while", "true", "false", "null", "undefined",
      ],
      tokenizer: {
        root: [
          [/\/\/.*$/, "comment"],
          [/@[a-zA-Z_]\w*/, "type.identifier"],
          [/\b(?:[ui]\d+|usize|isize|f16|f32|f64|f128|bool|void|noreturn|type|anyerror|comptime_int|comptime_float)\b/, "type.identifier"],
          [/[a-zA-Z_]\w*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
          [/0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?/, "number"],
          [/"([^"\\]|\\.)*"/, "string"],
          [/'([^'\\]|\\.)*'/, "string"],
          [/[{}()[\]]/, "@brackets"],
        ],
      },
    },
  });

  add({
    id: "nix",
    label: "Nix",
    extensions: [".nix"],
    configuration: {
      comments: { lineComment: "#", blockComment: ["/*", "*/"] },
      brackets: [
        ["{", "}"],
        ["[", "]"],
        ["(", ")"],
      ],
    },
    grammar: {
      keywords: ["let", "in", "with", "inherit", "rec", "if", "then", "else", "assert", "or", "import", "true", "false", "null"],
      tokenizer: {
        root: [
          [/#.*$/, "comment"],
          [/\/\*/, "comment", "@comment"],
          [/''/, "string", "@mlString"],
          [/"([^"\\]|\\.)*"/, "string"],
          [/\$\{[^}]+\}/, "variable"],
          [/[a-zA-Z_][\w'-]*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
          [/\b\d+(\.\d+)?\b/, "number"],
          [/[{}()[\]]/, "@brackets"],
        ],
        comment: [
          [/[^/*]+/, "comment"],
          [/\*\//, "comment", "@pop"],
          [/[/*]/, "comment"],
        ],
        mlString: [
          [/''/, "string", "@pop"],
          [/[^']+|'/, "string"],
        ],
      },
    },
  });
  add({
    id: "cuda",
    label: "CUDA",
    extensions: [".cu", ".cuh"],
    configuration: {
      comments: { lineComment: "//", blockComment: ["/*", "*/"] },
      brackets: [
        ["{", "}"],
        ["[", "]"],
        ["(", ")"],
        ["<<<", ">>>"],
      ],
      autoClosingPairs: [
        { open: "{", close: "}" },
        { open: "[", close: "]" },
        { open: "(", close: ")" },
        { open: '"', close: '"', notIn: ["string"] },
        { open: "'", close: "'", notIn: ["string", "comment"] },
      ],
    },
    themeRules: [
      { token: "cuda.qualifier", foreground: "c586c0", fontStyle: "bold" },
      { token: "cuda.builtin", foreground: "4ec9b0" },
      { token: "cuda.launch", foreground: "dcdcaa", fontStyle: "bold" },
    ],
    grammar: {
      defaultToken: "",
      tokenPostfix: ".cuda",
      keywords: [
        "alignas", "alignof", "and", "and_eq", "asm", "auto", "bitand", "bitor", "bool",
        "break", "case", "catch", "char", "char8_t", "char16_t", "char32_t", "class",
        "compl", "concept", "const", "consteval", "constexpr", "constinit", "const_cast",
        "continue", "co_await", "co_return", "co_yield", "decltype", "default", "delete",
        "do", "double", "dynamic_cast", "else", "enum", "explicit", "export", "extern",
        "false", "float", "for", "friend", "goto", "if", "inline", "int", "long",
        "mutable", "namespace", "new", "noexcept", "not", "not_eq", "nullptr", "operator",
        "or", "or_eq", "private", "protected", "public", "register", "reinterpret_cast",
        "requires", "return", "short", "signed", "sizeof", "static", "static_assert",
        "static_cast", "struct", "switch", "template", "this", "thread_local", "throw",
        "true", "try", "typedef", "typeid", "typename", "union", "unsigned", "using",
        "virtual", "void", "volatile", "wchar_t", "while", "xor", "xor_eq", "override", "final",
      ],
      cudaQualifiers: [
        "__global__", "__device__", "__host__", "__shared__", "__constant__",
        "__managed__", "__grid_constant__", "__restrict__", "__forceinline__",
        "__noinline__", "__launch_bounds__", "__align__", "__alignof__", "__inline__",
        "__CUDA_ARCH__",
      ],
      cudaBuiltins: [
        "threadIdx", "blockIdx", "blockDim", "gridDim", "warpSize",
        "__syncthreads", "__syncthreads_count", "__syncthreads_and", "__syncthreads_or",
        "__syncwarp", "__threadfence", "__threadfence_block", "__threadfence_system",
        "__shfl_sync", "__shfl_up_sync", "__shfl_down_sync", "__shfl_xor_sync",
        "__ballot_sync", "__any_sync", "__all_sync", "__activemask", "__lanemask_lt",
        "__ldg", "__fmaf_rn", "__fdividef", "__expf", "__logf", "__rsqrtf",
        "atomicAdd", "atomicSub", "atomicExch", "atomicMin", "atomicMax",
        "atomicInc", "atomicDec", "atomicCAS", "atomicAnd", "atomicOr", "atomicXor",
        "cudaMalloc", "cudaMallocManaged", "cudaMallocHost", "cudaMallocAsync",
        "cudaFree", "cudaFreeHost", "cudaFreeAsync",
        "cudaMemcpy", "cudaMemcpyAsync", "cudaMemcpyToSymbol", "cudaMemset", "cudaMemsetAsync",
        "cudaDeviceSynchronize", "cudaStreamSynchronize", "cudaStreamCreate", "cudaStreamDestroy",
        "cudaEventCreate", "cudaEventRecord", "cudaEventSynchronize", "cudaEventElapsedTime",
        "cudaGetLastError", "cudaPeekAtLastError", "cudaGetErrorString",
        "cudaGetDevice", "cudaSetDevice", "cudaGetDeviceProperties",
        "cudaFuncSetAttribute", "cudaOccupancyMaxActiveBlocksPerMultiprocessor",
      ],
      cudaTypes: [
        "dim3", "size_t", "ptrdiff_t", "uintptr_t", "intptr_t",
        "int8_t", "int16_t", "int32_t", "int64_t",
        "uint8_t", "uint16_t", "uint32_t", "uint64_t",
        "uchar", "ushort", "uint", "ulong",
        "char1", "char2", "char3", "char4", "uchar1", "uchar2", "uchar3", "uchar4",
        "short1", "short2", "short3", "short4", "ushort1", "ushort2", "ushort3", "ushort4",
        "int1", "int2", "int3", "int4", "uint1", "uint2", "uint3", "uint4",
        "long1", "long2", "long3", "long4", "ulong1", "ulong2", "ulong3", "ulong4",
        "longlong1", "longlong2", "ulonglong1", "ulonglong2",
        "float1", "float2", "float3", "float4", "double1", "double2", "double3", "double4",
        "half", "half2", "__half", "__half2", "__nv_bfloat16", "__nv_bfloat162",
        "__nv_fp8_e4m3", "__nv_fp8_e5m2", "nv_bfloat16", "nv_bfloat162",
        "cudaStream_t", "cudaEvent_t", "cudaError_t", "cudaDeviceProp", "cudaMemcpyKind",
        "cudaTextureObject_t", "cudaSurfaceObject_t", "cublasHandle_t", "cudnnHandle_t",
      ],
      operators: [
        "=", ">", "<", "!", "~", "?", ":", "==", "<=", ">=", "!=", "&&", "||",
        "++", "--", "+", "-", "*", "/", "&", "|", "^", "%", "<<", ">>",
        "+=", "-=", "*=", "/=", "&=", "|=", "^=", "%=", "<<=", ">>=", "->", "::",
      ],
      symbols: /[=><!~?:&|+\-*/^%]+/,
      escapes: /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{1,4}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[0-7]{1,3})/,
      tokenizer: {
        root: [
          [/<<</, "cuda.launch"],
          [/>>>/, "cuda.launch"],
          [/^\s*#\s*[a-zA-Z_]\w*/, "keyword.directive"],
          [
            /[a-zA-Z_]\w*/,
            {
              cases: {
                "@cudaQualifiers": "cuda.qualifier",
                "@cudaBuiltins": "cuda.builtin",
                "@cudaTypes": "type.identifier",
                "@keywords": "keyword",
                "@default": "identifier",
              },
            },
          ],
          { include: "@whitespace" },
          [/[{}()[\]]/, "@brackets"],
          [/[<>](?!@symbols)/, "@brackets"],
          [/@symbols/, { cases: { "@operators": "operator", "@default": "" } }],
          [/0[xX][0-9a-fA-F']+[uUlL]*/, "number.hex"],
          [/0[bB][01']+[uUlL]*/, "number.binary"],
          [/\d[\d']*\.\d[\d']*([eE][+-]?\d+)?[fFlL]?/, "number.float"],
          [/\d[\d']*[eE][+-]?\d+[fFlL]?/, "number.float"],
          [/\d[\d']*[uUlL]*/, "number"],
          [/[;,.]/, "delimiter"],
          [/"([^"\\]|\\.)*$/, "string.invalid"],
          [/"/, "string", "@string"],
          [/'[^\\']'/, "string"],
          [/(')(@escapes)(')/, ["string", "string.escape", "string"]],
          [/'/, "string.invalid"],
        ],
        whitespace: [
          [/[ \t\r\n]+/, ""],
          [/\/\*/, "comment", "@comment"],
          [/\/\/.*$/, "comment"],
        ],
        comment: [
          [/[^/*]+/, "comment"],
          [/\*\//, "comment", "@pop"],
          [/[/*]/, "comment"],
        ],
        string: [
          [/[^\\"]+/, "string"],
          [/@escapes/, "string.escape"],
          [/\\./, "string.escape.invalid"],
          [/"/, "string", "@pop"],
        ],
      },
    },
  });

  add({
    id: "asm",
    label: "Assembly / PTX",
    extensions: [".ptx", ".s", ".asm"],
    configuration: {
      comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    },
    grammar: {
      tokenizer: {
        root: [
          [/\/\/.*$/, "comment"],
          [/#.*$/, "comment"],
          [/;.*$/, "comment"],
          [/\/\*/, "comment", "@comment"],
          [/^\s*[A-Za-z_.$][\w.$]*:/, "type.identifier"],
          [/\.[a-zA-Z_][\w.]*/, "keyword"],
          [/%[a-zA-Z_]\w*/, "variable"],
          [/\b(?:r|e|x|w|v|z|xmm|ymm|zmm)[a-z0-9]{1,3}\b/, "variable"],
          [/0x[0-9a-fA-F]+/, "number.hex"],
          [/\b\d+\b/, "number"],
          [/"([^"\\]|\\.)*"/, "string"],
        ],
        comment: [
          [/[^/*]+/, "comment"],
          [/\*\//, "comment", "@pop"],
          [/[/*]/, "comment"],
        ],
      },
    },
  });
  return () => undo.splice(0).forEach((fn) => fn());
}
