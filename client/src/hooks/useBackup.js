import { useMutation, useQueryClient } from '@tanstack/react-query';
import retroApi from '../api/retroApi';

// The whole setup as one object, to be saved as a file
export function useExportBackup() {
  return useMutation({
    mutationFn: () => retroApi.post('/backup/export', {}, { timeout: 60_000 }).then((r) => r.data),
  });
}

export function useRestoreBackup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (backup) => retroApi.post('/backup/restore', backup, { timeout: 120_000 }).then((r) => r.data),
    // Everything on screen may have changed
    onSuccess: () => queryClient.invalidateQueries(),
  });
}
