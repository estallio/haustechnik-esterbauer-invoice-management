import React, { useCallback } from 'react';

import { useDispatch, useSelector } from 'react-redux';

import { TextField } from '@fluentui/react/lib/TextField';

const AdditionalText = ({ id, select, update, className }) => {
  const dispatch = useDispatch();

  const text = useSelector((state) => select(state, id).text);

  const textChanged = useCallback(
    (e, value) => {
      dispatch(update({ id, changes: { text: value } }));
    },
    [dispatch],
  );

  return (
    <TextField value={text} className={className} onChange={textChanged} />
  );
};

export default React.memo(AdditionalText);
