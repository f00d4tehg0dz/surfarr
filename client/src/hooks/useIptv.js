import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import retroApi from '../api/retroApi';

// Reading a playlist and its guide can take a while (big files, slow hosts)
const SLOW = { timeout: 300_000 };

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
        queryClient.setQueryData(['iptvSources'], (old) => ({ sources: data.sources, nextStart: data.nextStart, maxChannels: data.maxChannels, profiles: data.profiles || old?.profiles || [] }));
      }
      queryClient.invalidateQueries({ queryKey: ['iptvChannels'] });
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

// One source's channels: which guide channel each has, and its profile
export function useIptvChannels(id) {
  return useQuery({
    queryKey: ['iptvChannels', id],
    queryFn: () => retroApi.get(`/iptv/sources/${encodeURIComponent(id)}/channels`).then((r) => r.data),
    enabled: !!id,
    retry: false,
  });
}

// Look for a guide channel by name, to pick one by hand
export function searchIptvGuide(id, q) {
  return retroApi.get(`/iptv/sources/${encodeURIComponent(id)}/guide`, { params: { q } }).then((r) => r.data.channels || []);
}

// Stream profiles come back with every answer; keep them next to the sources
function useProfileChange(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data) => {
      if (data?.profiles) queryClient.setQueryData(['iptvSources'], (old) => (old ? { ...old, profiles: data.profiles } : old));
    },
  });
}

export function useSaveIptvProfile() {
  return useProfileChange(({ id, profile }) => retroApi.post('/iptv/profiles', { id, profile }).then((r) => r.data));
}

export function useDeleteIptvProfile() {
  return useProfileChange((id) => retroApi.delete(`/iptv/profiles/${encodeURIComponent(id)}`).then((r) => r.data));
}
