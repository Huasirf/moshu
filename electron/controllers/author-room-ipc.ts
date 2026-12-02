import { ipcMain } from 'electron'
import type { AuthorRoomChange, AuthorRoomDayQuery } from '../../src/shared/author-rooms'
import type { AuthorRoomService } from '../services/author-room-service'

export function registerAuthorRoomIpc(rooms: () => AuthorRoomService) {
  ipcMain.handle('author-rooms:state', () => rooms().state())
  ipcMain.handle('author-rooms:page', (_event, roomId: string, before?: number) => rooms().page(roomId, before))
  ipcMain.handle('author-rooms:day', (_event, query: AuthorRoomDayQuery) => rooms().day(query))
  ipcMain.handle('author-rooms:change', (_event, input: AuthorRoomChange) => rooms().change(input))
}
