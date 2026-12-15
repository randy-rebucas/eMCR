import { Modal, ModalProps } from 'react-native';
import { useAppLocked } from '@/lib/appLock';

/**
 * React Native's Modal, hidden at once while App Lock covers the app: a native modal sits above
 * the app's own views, so the lock screen (components/PrivacyGuard.tsx) can't cover an open one. It
 * comes back after the unlock if `visible` still says so. Use it for every modal in the app.
 */
export function LockableModal({ visible, animationType, ...props }: ModalProps) {
  const locked = useAppLocked();
  return <Modal {...props} visible={!!visible && !locked} animationType={locked ? 'none' : animationType} />;
}
