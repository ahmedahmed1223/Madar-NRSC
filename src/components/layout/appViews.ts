import { lazyWithRetry } from "../../services/lazyWithRetry";
// Views are code-split so the first load only ships what is on screen.
export const DashboardView = lazyWithRetry(() =>
	import("../../views/DashboardView").then((m) => ({
		default: m.DashboardView,
	})),
);
export const MonitorRoomView = lazyWithRetry(() =>
	import('../../views/MonitorRoomView').then((m) => ({ default: m.MonitorRoomView })),
);
export const WiresView = lazyWithRetry(() =>
	import("../../views/WiresView").then((m) => ({ default: m.WiresView })),
);
export const NewsListView = lazyWithRetry(() =>
	import("../../views/NewsListView").then((m) => ({ default: m.NewsListView })),
);
export const NewsEditorView = lazyWithRetry(() =>
	import("../../views/NewsEditorView").then((m) => ({
		default: m.NewsEditorView,
	})),
);
export const ProgramsView = lazyWithRetry(() =>
	import("../../views/ProgramsView").then((m) => ({ default: m.ProgramsView })),
);
export const EpisodesView = lazyWithRetry(() =>
	import("../../views/EpisodesView").then((m) => ({ default: m.EpisodesView })),
);
export const EpisodeWorkspaceView = lazyWithRetry(() =>
	import("../../views/EpisodeWorkspaceView").then((m) => ({
		default: m.EpisodeWorkspaceView,
	})),
);
export const GuestsView = lazyWithRetry(() =>
	import("../../views/GuestsView").then((m) => ({ default: m.GuestsView })),
);
export const TasksView = lazyWithRetry(() =>
	import("../../views/TasksView").then((m) => ({ default: m.TasksView })),
);
export const AnnouncementsView = lazyWithRetry(() =>
	import("../../views/AnnouncementsView").then((m) => ({
		default: m.AnnouncementsView,
	})),
);
export const WorkProjectsView=lazyWithRetry(()=>import('../../views/WorkProjectsView').then(m=>({default:m.WorkProjectsView})));
export const ProductionCenterView=lazyWithRetry(()=>import('../../views/ProductionCenterView').then(m=>({default:m.ProductionCenterView})));
export const WorkFocusView = lazyWithRetry(() =>
  import('../../views/WorkFocusView').then(module => ({ default: module.WorkFocusView })),
);
export const HrWorkspaceView = lazyWithRetry(() => import("../../views/HrWorkspaceView"));
export const WorkCalendarView = lazyWithRetry(() =>
	import("../../views/WorkCalendarView").then((m) => ({
		default: m.WorkCalendarView,
	})),
);
export const CalendarView = lazyWithRetry(() =>
	import("../../views/CalendarView").then((m) => ({ default: m.CalendarView })),
);
export const MediaLibraryView = lazyWithRetry(() =>
	import("../../views/MediaLibraryView").then((m) => ({
		default: m.MediaLibraryView,
	})),
);
export const ReportsView = lazyWithRetry(() =>
	import("../../views/ReportsView").then((m) => ({ default: m.ReportsView })),
);
export const AuditLogsView = lazyWithRetry(() =>
	import("../../views/AuditLogsView").then((m) => ({
		default: m.AuditLogsView,
	})),
);
export const UsersView = lazyWithRetry(() =>
	import("../../views/UsersView").then((m) => ({ default: m.UsersView })),
);
export const SettingsView = lazyWithRetry(() =>
	import("../../views/SettingsView").then((m) => ({ default: m.SettingsView })),
);
export const TestingView = lazyWithRetry(() =>
	import("../../views/TestingView").then((m) => ({ default: m.TestingView })),
);
export const OnAirView = lazyWithRetry(() =>
	import("../../views/OnAirView").then((m) => ({ default: m.OnAirView })),
);
export const PrompterView = lazyWithRetry(() =>
	import("../../views/PrompterView").then((m) => ({ default: m.PrompterView })),
);
export const StudioScreenView = lazyWithRetry(() =>
	import("../../views/StudioScreenView").then((m) => ({
		default: m.StudioScreenView,
	})),
);
export const WallboardView = lazyWithRetry(() =>
	import("../../views/WallboardView").then((m) => ({
		default: m.WallboardView,
	})),
);
export const TrashView = lazyWithRetry(() =>
	import("../../views/TrashView").then((m) => ({ default: m.TrashView })),
);
export const HelpView = lazyWithRetry(() =>
	import("../../views/HelpView").then((m) => ({ default: m.HelpView })),
);
export const GuideView = lazyWithRetry(() =>
	import("../../views/GuideView").then((m) => ({ default: m.GuideView })),
);
export const WhatsNewView = lazyWithRetry(() =>
	import("../../views/WhatsNewView").then((m) => ({ default: m.WhatsNewView })),
);
export const PersonalNotesView = lazyWithRetry(() =>
	import("../../views/PersonalNotesView").then((m) => ({
		default: m.PersonalNotesView,
	})),
);
export const PersonalTasksView = lazyWithRetry(() =>
	import("../../views/PersonalTasksView").then((m) => ({
		default: m.PersonalTasksView,
	})),
);
export const RequestsView = lazyWithRetry(() =>
	import("../../views/RequestsView").then((m) => ({ default: m.RequestsView })),
);
export const MyRosterView = lazyWithRetry(() =>
  import('../../views/MyRosterView').then(module => ({ default: module.MyRosterView })),
);

export const RosterView = lazyWithRetry(() =>
	import("../../views/RosterView").then((m) => ({ default: m.RosterView })),
);
export const BulletinsView = lazyWithRetry(() =>
	import("../../views/BulletinsView").then((m) => ({
		default: m.BulletinsView,
	})),
);
export const BulletinRundownView = lazyWithRetry(() =>
	import("../../views/BulletinRundownView").then((m) => ({
		default: m.BulletinRundownView,
	})),
);
export const DatabaseManagerView = lazyWithRetry(() =>
	import("../../views/DatabaseManagerView").then((m) => ({
		default: m.DatabaseManagerView,
	})),
);
export const ProgramDetailView = lazyWithRetry(() =>
	import("../../views/ProgramDetailView").then((m) => ({
		default: m.ProgramDetailView,
	})),
);
export const StoriesView = lazyWithRetry(() =>
	import("../../views/StoriesView").then((m) => ({ default: m.StoriesView })),
);
export const DiaryView = lazyWithRetry(() =>
	import("../../views/DiaryView").then((m) => ({ default: m.DiaryView })),
);
export const BookingsView = lazyWithRetry(() =>
	import("../../views/BookingsView").then((m) => ({ default: m.BookingsView })),
);
export const ProductionCardsView = lazyWithRetry(() =>
	import("../../views/ProductionCardsView").then((m) => ({
		default: m.ProductionCardsView,
	})),
);
export const MessagesView = lazyWithRetry(() =>
	import("../../views/MessagesView").then((m) => ({ default: m.MessagesView })),
);
export const WorkloadView = lazyWithRetry(() =>
	import("../../views/WorkloadView").then((m) => ({ default: m.WorkloadView })),
);
export const NotificationSettingsView = lazyWithRetry(() =>
	import("../../views/NotificationSettingsView").then((m) => ({
		default: m.NotificationSettingsView,
	})),
);

export const WorkLogView = lazyWithRetry(() =>
  import('../tasks/WorkLogPanel').then(m => ({ default: m.WorkLogPanel })),
);
export const WorkLogSettings = lazyWithRetry(() =>
  import('../settings/WorkLogSettings').then(m => ({ default: m.WorkLogSettings })),
);

export const CgNewsroomView = lazyWithRetry(() =>
  import('../../views/CgNewsroomView').then(m => ({ default: m.CgNewsroomView })),
);

export const PreparationStudioView = lazyWithRetry(() =>
  import('../../views/PreparationStudioView').then(m => ({ default: m.PreparationStudioView })),
);

export const StudioAppsView = lazyWithRetry(() =>
  import('../../views/StudioAppsView').then(m => ({ default: m.StudioAppsView })),
);
