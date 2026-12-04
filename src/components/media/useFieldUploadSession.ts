import { useEffect } from 'react';
import { startFieldUploads } from '../../services/fieldUploadQueue';

export function useFieldUploadSession(userId?: string) {
  useEffect(() => { if (userId && typeof indexedDB !== 'undefined') return startFieldUploads(userId); }, [userId]);
}
