import { Dialog, DialogFooter, DialogType } from '@fluentui/react/lib/Dialog';
import { DefaultButton, PrimaryButton } from '@fluentui/react/lib/Button';

const ConfirmationModal = ({
  isVisible,
  title,
  text,
  modalConfirm,
  modalCancel,
}) => {
  const dialogContentProps = {
    type: DialogType.normal,
    title,
    subText: text,
  };

  const modalProps = {
    isBlocking: true,
    styles: { main: { maxWidth: 450 } },
  };

  return (
    <Dialog
      hidden={!isVisible}
      onDismiss={() => modalCancel()}
      dialogContentProps={dialogContentProps}
      modalProps={modalProps}
    >
      <DialogFooter>
        <DefaultButton onClick={() => modalConfirm()} text="Ja" />
        <PrimaryButton onClick={() => modalCancel()} text="Nein" />
      </DialogFooter>
    </Dialog>
  );
};

export default ConfirmationModal;
