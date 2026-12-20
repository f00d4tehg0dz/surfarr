import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import retroApi from '../api/retroApi';

export function useMyChannels() {
  return useQuery({
    queryKey: ['myChannels'],
    queryFn: () => retroApi.get('/mychannels').then((r) => r.data),
    retry: false,
  });
}

// Every change answers with the fresh list, and moves a channel in or out of the lineup
function useChange(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data) => {
      if (data?.channels) queryClient.setQueryData(['myChannels'], (old) => ({ ...(old || {}), ...data }));
      queryClient.invalidateQueries({ queryKey: ['channels'] });
      queryClient.invalidateQueries({ queryKey: ['pluginsInstalled'] });
    },
  });
}

export function useSaveMyChannel() {
  return useChange((body) => retroApi.post('/mychannels', body).then((r) => r.data));
}

export function useDeleteMyChannel() {
  return useChange((id) => retroApi.delete(`/mychannels/${encodeURIComponent(id)}`).then((r) => r.data));
}
