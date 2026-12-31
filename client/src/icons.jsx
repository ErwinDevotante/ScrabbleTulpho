import React from 'react';
import {
  Search, History, Ellipsis, Menu, Maximize, Box, Video, ShoppingBag, Bot, Shuffle, Undo2, ArrowDownToLine, Check, X, Copy, Play, Pause,
  SkipForward, Volume2, VolumeX, Trophy, Smartphone, Tv, Clock, EyeOff, Eye, Square, RotateCcw, Settings, ArrowLeftRight, LayoutGrid,
  ArrowDownAZ, Hand, Upload, WifiOff, Gavel, UserX, ListChecks, Zap, Flame, Target, Drama, Plus, Lightbulb,
} from 'lucide-react';

const SET = {
  search: Search, history: History, more: Ellipsis, menu: Menu, full: Maximize, cube: Box, camera: Video, bag: ShoppingBag, bot: Bot,
  shuffle: Shuffle, undo: Undo2, recall: ArrowDownToLine, check: Check, x: X, copy: Copy, play: Play, pause: Pause, skip: SkipForward,
  sound: Volume2, mute: VolumeX, trophy: Trophy, phone: Smartphone, tv: Tv, clock: Clock, hide: EyeOff, show: Eye, stop: Square,
  again: RotateCcw, settings: Settings, swap: ArrowLeftRight, board: LayoutGrid, sort: ArrowDownAZ, hand: Hand, upload: Upload,
  offline: WifiOff, gavel: Gavel, kick: UserX, latest: ListChecks, speed: Zap, fire: Flame, target: Target, bluff: Drama, plus: Plus, idea: Lightbulb,
};
export default function Icon({ name, className = '' }) {
  const I = SET[name];
  return <I className={`icon ${className}`} aria-hidden="true" />;
}
