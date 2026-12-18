import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import retroApi from '../api/retroApi';

// Reading a playlist and its guide can take a while (big files, slow hosts)
const SLOW = { timeout: 150_000 };

export function useIptvSources() {
  return useQuery({
    queryKey: ['iptvSources'],
    queryFn: () => retroApi.get('/iptv/sources').then((r) => r.data),
    retry: false,
  });
}

// Read a playlist without saving anything: what channels are in it?
export function useIptvPreview() {
  return useMutation({
    mutationFn: (config) => retroApi.post('/iptv/preview', config, SLOW).then((r) => r.data),
  });
}

// Every change answers with the fresh list of sources, and moves channels
// in or out of the lineup.
function useLineupChange(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data) => {
      if (data?.sources) {
        queryClient.setQueryData(['iptvSources'], { sources: data.sources, nextStart: data.nextStart, maxChannels: data.maxChannels });
      }
      queryClient.invalidateQueries({ queryKey: ['channels'] });
      queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });
}

export function useSaveIptvSource() {
  return useLineupChange(({ id, config }) => retroApi.post('/iptv/sources', { id, config }, SLOW).then((r) => r.data));
}

export function useDeleteIptvSource() {
  return useLineupChange((id) => retroApi.delete(`/iptv/sources/${encodeURIComponent(id)}`, SLOW).then((r) => r.data));
}

export function useRefreshIptv() {
  return useLineupChange((id) => retroApi.post('/iptv/refresh', id ? { id } : {}, SLOW).then((r) => r.data));
}
