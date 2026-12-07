import { apiFetch } from '../../services/http';
import type { MediaProject, MediaProjectInput } from '../../shared/mediaProjects';

const endpoint = '/api/v1/media-projects';

export const loadPrivateMediaProjects = (signal?: AbortSignal) =>
  apiFetch<{ items: MediaProject[] }>(endpoint, { signal, cache: 'no-store' });

export const savePrivateMediaProject = (id: string, input: MediaProjectInput) =>
  apiFetch<MediaProject>(endpoint + '/' + encodeURIComponent(id), { method: 'PUT', json: input });
