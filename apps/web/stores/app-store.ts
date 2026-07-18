import { create } from "zustand";
import type {
  User,
  Job,
  SourceVideo,
  Character,
  SubtitleTemplate,
  ProjectMode,
  ScriptInputMode,
  SubtitlePosition,
  EditorState,
  ProjectFolder,
  CompletedTask,
  HardAd,
  BootstrapData,
} from "@/types";

// ─── App Store ───
interface AppState {
  // Auth & User
  user: User | null;
  setUser: (user: User) => void;

  // Navigation
  activeTab:
    | "command-center"
    | "create"
    | "discovery"
    | "production"
    | "projects"
    | "publishing-assets"
    | "settings";
  setActiveTab: (tab: AppState["activeTab"]) => void;

  // Jobs
  jobs: Job[];
  setJobs: (jobs: Job[]) => void;
  updateJob: (jobId: string, patch: Partial<Job>) => void;
  addJob: (job: Job) => void;
  removeJob: (jobId: string) => void;

  // Source Videos
  sourceVideos: SourceVideo[];
  setSourceVideos: (videos: SourceVideo[]) => void;
  addSourceVideos: (videos: SourceVideo[]) => void;

  // Config Options
  characters: Character[];
  subtitleTemplates: SubtitleTemplate[];
  hardAds: HardAd[];
  setConfig: (config: Partial<Pick<AppState, "characters" | "subtitleTemplates" | "hardAds">>) => void;

  // Selection State (ParkourForge / Remix mode)
  selectedCharacterIds: string[];
  setSelectedCharacterIds: (ids: string[]) => void;
  subtitleTemplateId: string;
  setSubtitleTemplateId: (id: string) => void;
  subtitlePosition: SubtitlePosition;
  setSubtitlePosition: (pos: SubtitlePosition) => void;
  projectMode: ProjectMode;
  setProjectMode: (mode: ProjectMode) => void;
  scriptInputMode: ScriptInputMode;
  setScriptInputMode: (mode: ScriptInputMode) => void;

  // Ad Brief
  adBrief: {
    productName: string;
    productSummary: string;
    productUrl: string;
    targetAudience: string;
    ctaText: string;
  };
  setAdBrief: (brief: Partial<AppState["adBrief"]>) => void;

  // Folders
  folders: ProjectFolder[];
  setFolders: (folders: ProjectFolder[]) => void;
  addFolder: (folder: ProjectFolder) => void;
  updateFolder: (folderId: string, patch: Partial<ProjectFolder>) => void;
  removeFolder: (folderId: string) => void;

  // Completed Tasks
  completedTasks: CompletedTask[];
  setCompletedTasks: (tasks: CompletedTask[]) => void;

  // Editor
  activeEditorJobId: string | null;
  setActiveEditorJobId: (id: string | null) => void;
  editorState: EditorState | null;
  setEditorState: (state: EditorState | null) => void;
  editorDirty: boolean;
  setEditorDirty: (dirty: boolean) => void;

  // UI State
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;

  // Bootstrap
  isLoading: boolean;
  setIsLoading: (loading: boolean) => void;
  bootstrap: (data: BootstrapData) => void;
}

export const useAppStore = create<AppState>((set) => ({
  // Auth
  user: null,
  setUser: (user) => set({ user }),

  // Navigation
  activeTab: "command-center",
  setActiveTab: (activeTab) => set({ activeTab }),

  // Jobs
  jobs: [],
  setJobs: (jobs) => set({ jobs }),
  updateJob: (jobId, patch) =>
    set((state) => ({
      jobs: state.jobs.map((j) => (j.id === jobId ? { ...j, ...patch } : j)),
    })),
  addJob: (job) => set((state) => ({ jobs: [job, ...state.jobs] })),
  removeJob: (jobId) =>
    set((state) => ({ jobs: state.jobs.filter((j) => j.id !== jobId) })),

  // Source Videos
  sourceVideos: [],
  setSourceVideos: (sourceVideos) => set({ sourceVideos }),
  addSourceVideos: (videos) =>
    set((state) => ({ sourceVideos: [...state.sourceVideos, ...videos] })),

  // Config
  characters: [],
  subtitleTemplates: [],
  hardAds: [],
  setConfig: (config) => set(config),

  // Selection
  selectedCharacterIds: [],
  setSelectedCharacterIds: (selectedCharacterIds) => set({ selectedCharacterIds }),
  subtitleTemplateId: "signal-yellow",
  setSubtitleTemplateId: (subtitleTemplateId) => set({ subtitleTemplateId }),
  subtitlePosition: "safe",
  setSubtitlePosition: (subtitlePosition) => set({ subtitlePosition }),
  projectMode: "growth",
  setProjectMode: (projectMode) => set({ projectMode }),
  scriptInputMode: "topic",
  setScriptInputMode: (scriptInputMode) => set({ scriptInputMode }),

  // Ad Brief
  adBrief: {
    productName: "",
    productSummary: "",
    productUrl: "",
    targetAudience: "",
    ctaText: "",
  },
  setAdBrief: (brief) =>
    set((state) => ({ adBrief: { ...state.adBrief, ...brief } })),

  // Folders
  folders: [],
  setFolders: (folders) => set({ folders }),
  addFolder: (folder) => set((state) => ({ folders: [...state.folders, folder] })),
  updateFolder: (folderId, patch) =>
    set((state) => ({
      folders: state.folders.map((f) =>
        f.id === folderId ? { ...f, ...patch } : f
      ),
    })),
  removeFolder: (folderId) =>
    set((state) => ({ folders: state.folders.filter((f) => f.id !== folderId) })),

  // Completed Tasks
  completedTasks: [],
  setCompletedTasks: (completedTasks) => set({ completedTasks }),

  // Editor
  activeEditorJobId: null,
  setActiveEditorJobId: (activeEditorJobId) => set({ activeEditorJobId }),
  editorState: null,
  setEditorState: (editorState) => set({ editorState }),
  editorDirty: false,
  setEditorDirty: (editorDirty) => set({ editorDirty }),

  // UI
  sidebarCollapsed: false,
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  commandPaletteOpen: false,
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  // Loading
  isLoading: true,
  setIsLoading: (isLoading) => set({ isLoading }),

  // Bootstrap
  bootstrap: (data) =>
    set({
      user: data.user,
      jobs: data.jobs,
      characters: data.characters,
      subtitleTemplates: data.subtitleTemplates,
      hardAds: data.hardAds || [],
      folders: data.folders || [],
      completedTasks: data.completedTasks || [],
      isLoading: false,
    }),
}));
