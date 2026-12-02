import { useEffect } from 'react';
import { useSelector } from 'react-redux';
import { useBlocker } from 'react-router';

import { Dialog, DialogType, DialogFooter } from '@fluentui/react/lib/Dialog';
import { PrimaryButton, DefaultButton } from '@fluentui/react/lib/Button';

import { selectIsDocumentDirty } from '../../../redux/DocumentStatus';

const unsavedChangesText = 'Änderungen nicht gespeichert, trotzdem fortfahren?';

const dialogContentProps = {
  type: DialogType.normal,
  title: 'Achtung',
  subText: unsavedChangesText,
};

const modalProps = {
  isBlocking: true,
  styles: { main: { maxWidth: 450 } },
};

const DocumentDirtyDialog = () => {
  const isDocumentDirty = useSelector(selectIsDocumentDirty);

  // blocks in-app navigation (links, back button) while there are unsaved changes
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      isDocumentDirty && currentLocation.pathname !== nextLocation.pathname,
  );

  // warns before closing/reloading the tab while there are unsaved changes
  useEffect(() => {
    if (!isDocumentDirty) return undefined;

    const onBeforeUnload = (event) => {
      event.preventDefault();
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDocumentDirty]);

  return (
    <Dialog
      hidden={blocker.state !== 'blocked'}
      onDismiss={() => blocker.reset?.()}
      dialogContentProps={dialogContentProps}
      modalProps={modalProps}
    >
      <DialogFooter>
        <DefaultButton onClick={() => blocker.proceed?.()} text="Ja" />
        <PrimaryButton onClick={() => blocker.reset?.()} text="Nein" />
      </DialogFooter>
    </Dialog>
  );
};

export default DocumentDirtyDialog;
