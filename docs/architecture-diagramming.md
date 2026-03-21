# Privmeta Architecture Diagramming Notes

This document is a diagram-first map of the app boundaries and the main flows worth drawing. It focuses on the runtime shape of the system, not on implementation details.

## Runtime Boundaries

### 1. Renderer

The renderer is the Next.js UI layer in `app/` and `components/`.

- Owns the visible user experience.
- Handles local UI state, file selection, progress display, and user actions.
- Calls into the desktop bridge for anything that must cross into Electron or the native repair worker.

### 2. Electron Main Process

The main process lives in `electron/main.cjs`.

- Owns the application shell and privileged desktop capabilities.
- Receives IPC from the renderer through the preload bridge.
- Coordinates file-system access, native process launch, and any work that should not run in the browser context.

### 3. Preload Bridge

The preload layer is `electron/preload.cjs`.

- Exposes a narrow, typed API to the renderer.
- Prevents the renderer from touching Node/Electron internals directly.
- Is the main trust boundary between UI code and privileged desktop code.

### 4. Shared Contracts

Shared typing and API contracts are in `lib/desktop.ts` and `types/desktop.d.ts`.

- Define the shape of desktop operations, IPC messages, and bridge return values.
- Keep the renderer and Electron process aligned.
- Should be reflected in any architecture diagram that shows request/response or event payloads.

### 5. Native Repair Worker

The media repair worker is `desktop/vendor/video-healer/video_healer.py`.

- Performs the heavier repair/processing work outside the renderer.
- Is reached indirectly through the Electron main process.
- Represents a separate execution environment and failure domain.

### 6. Client-Side Metadata Cleanup

The browser-side metadata cleanup utilities live in `utils/stripMetadata.ts` and related utilities.

- Run in the renderer context.
- Handle privacy-oriented cleanup before upload, export, or sharing.
- Do not cross the desktop boundary unless a workflow explicitly needs native help.

## Important Data Flows

### A. User Interaction to Desktop Action

1. User clicks an action in the renderer.
2. Renderer code calls the typed bridge API.
3. Preload forwards the request via IPC.
4. Main process validates the request and performs the privileged operation.
5. Main process returns a result or progress event to the renderer.

### B. File Cleanup Flow

1. Renderer receives selected media or file data.
2. Client utilities sanitize metadata in-browser where possible.
3. Renderer updates state and shows the cleaned output.
4. If native repair is needed, the request is escalated through Electron.

### C. Video Repair Flow

1. Renderer submits a repair request.
2. Main process starts or coordinates the Python worker.
3. Worker processes the media and writes results to an agreed location or stream.
4. Main process relays completion, errors, and progress back to the renderer.

### D. Contract-Driven IPC

1. Renderer calls a method defined in `lib/desktop.ts`.
2. Preload exposes the same contract shape to the browser side.
3. Main process implements the paired IPC handler.
4. `types/desktop.d.ts` documents the bridge surface for TypeScript consumers.

## Recommended Diagrams

### 1. System Boundary Diagram

Draw the top-level split between:

- Next.js renderer
- Electron preload
- Electron main
- Python repair worker
- Local file system

Use this to establish trust boundaries and where each class of logic runs.

### 2. Sequence Diagram for a Repair Request

Show the path from user action to final result:

- Renderer
- Preload
- Main process
- Python worker
- Renderer result update

This is the most important flow to document because it crosses every runtime boundary.

### 3. IPC Contract Diagram

Show the narrow bridge surface exposed to the renderer.

- Method names or capability groups from `lib/desktop.ts`
- Payload shapes from `types/desktop.d.ts`
- Direction of requests, responses, and progress events

This diagram helps reviewers see where the renderer is intentionally constrained.

### 4. Metadata Cleanup Flow

Show the purely client-side path for metadata stripping.

- Input file or media object
- `utils/stripMetadata.ts`
- Sanitized output
- Optional handoff to share/export logic

This diagram is useful for distinguishing browser-only work from desktop-mediated work.

## Mermaid Starter

```mermaid
flowchart LR
  U[User] --> R[Next.js Renderer<br/>app/ + components/]
  R --> P[electron/preload.cjs]
  P --> M[electron/main.cjs]
  M --> W[video_healer.py]
  R --> C[utils/stripMetadata.ts]
  M --> FS[(Local File System)]
  W --> FS
```

```mermaid
sequenceDiagram
  participant U as User
  participant R as Renderer
  participant P as Preload
  participant M as Main
  participant W as Python Worker

  U->>R: Trigger repair or export
  R->>P: Call desktop API
  P->>M: IPC request
  M->>W: Start processing
  W-->>M: Result / progress
  M-->>R: Completion / error
```

## Diagramming Rules of Thumb

- Keep renderer code on one side of the boundary and privileged code on the other.
- Show `electron/preload.cjs` explicitly; it is the security chokepoint.
- Treat the Python worker as a separate process, not as a library call.
- Show client-side metadata cleanup separately from native repair so privacy and processing concerns do not get blurred together.
- Prefer one boundary per diagram. If a diagram tries to show everything, split it.
