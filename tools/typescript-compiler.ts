import type { SourceFile } from "typescript/ast";
import { createFileSystem, serverFS } from "typescript/fs";
import type { FileSystemCallbacks } from "typescript/fs";
import { API, ModuleKind, ModuleResolutionKind } from "typescript/sync";
import type { Checker, ModuleResolver } from "typescript/sync";
import { runGateCli } from "./lint-fs.ts";

const BYTE_ORDER_MARK = "\uFEFF";
const TYPESCRIPT_FILE_RE = /\.[cm]?tsx?$/;

const RUNTIME_FILES: FileSystemCallbacks = {
  directoryExists: serverFS.useOS,
  fileExists: (file) => (TYPESCRIPT_FILE_RE.test(file) ? false : serverFS.useOS),
  getAccessibleEntries: serverFS.useOS,
  readFile: serverFS.useOS,
  realpath: serverFS.useOS,
  removeFile: serverFS.useOS,
  stat: serverFS.useOS,
  writeFile: serverFS.useOS,
};

let running: API | undefined;

function compiler(): API {
  running ??= new API({ fs: RUNTIME_FILES });
  return running;
}

export function closeCompiler(): void {
  running?.close();
  running = undefined;
}

export function runCompilerGateCli(
  metaUrl: string,
  main: (argv: ReadonlyArray<string>) => number,
): void {
  runGateCli(metaUrl, (argv) => {
    try {
      return main(argv);
    } finally {
      closeCompiler();
    }
  });
}

function blankByteOrderMark(source: string): string {
  return source.startsWith(BYTE_ORDER_MARK) ? ` ${source.slice(1)}` : source;
}

export function parseSource(file: string, source: string): SourceFile {
  const retained = compiler().createSourceFile(file, blankByteOrderMark(source));
  retained.dispose();
  return retained.sourceFile;
}

export interface SameFileProgram {
  readonly checker: Checker;
  readonly dispose: () => void;
}

export function sameFileProgram({ fileName, text }: SourceFile): SameFileProgram {
  const snapshot = compiler().createSnapshot({
    fileSystem: createFileSystem([[fileName, text]]),
    createPrograms: [
      { rootFiles: [fileName], compilerOptions: { noLib: true, noResolve: true, types: [] } },
    ],
  });
  const [program] = snapshot.operation.createdPrograms;
  return { checker: program.getProject().checker, dispose: () => snapshot.dispose() };
}

export function createRuntimeModuleResolver(): ModuleResolver {
  return compiler().createModuleResolver({
    module: ModuleKind.NodeNext,
    moduleResolution: ModuleResolutionKind.NodeNext,
    allowJs: true,
    resolveJsonModule: true,
  });
}
