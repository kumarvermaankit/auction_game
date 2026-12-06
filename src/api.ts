import axios, { AxiosInstance, AxiosResponse } from 'axios';
import { io } from 'socket.io-client';

const api: AxiosInstance = axios.create({
  baseURL: process.env.REACT_APP_API_BASE || 'http://localhost:5003',
  withCredentials: true,
});

export const signIn = async (email: string, password: string) => {
  const response: AxiosResponse = await api.post('/auth/login', { email, password });
  return response.data.success
    ? { token: response.data.token, user: response.data.user }
    : { token: null, user: null, error: response.data.error };
};

export const signOut = async () => {
  await api.post('/auth/logout');
  localStorage.removeItem('auctionAccessToken');
  localStorage.removeItem('auctionUser');
};

export const createRoom = async (payload: any) => {
  const response: AxiosResponse = await api.post('/auction/rooms', {
    name: payload.roomName,
    selectedTeamId: payload.selectedTeamId,
    startingPurse: payload.startingPurse,
    squadSize: payload.squadSize,
    timer: payload.timer,
    cpuDifficulty: payload.cpuDifficulty,
    fillCpu: payload.fillCpu,
  });
  return response.data;
};

export const joinAuction = async (code: string) => {
  const response: AxiosResponse = await api.post('/auction/rooms/join', { code });
  return response.data;
};

export const fetchAuctionState = async (code: string) => {
  const response: AxiosResponse = await api.get(`/auction/rooms/${code}`);
  return response.data;
};

// Socket.io hook
export const initSocket = (token: string, onStateChange: (state: any) => void) => {
  const socket = io(`${process.env.REACT_APP_API_BASE || 'http://localhost:5003'}/auction`, {
    auth: { token },
  });
  
  socket.on('auction:subscribe', (data: any) => {
    onStateChange(data.state);
  });
  
  return socket;
};
