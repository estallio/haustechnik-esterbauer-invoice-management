import React, { useCallback } from 'react';

import { useDispatch, useSelector } from 'react-redux';

import { TextField } from '@fluentui/react/lib/TextField';

import { getNumberErrorMessage } from '../../../../../../utils/numberUtils';

const Amount = ({ id, select, update, className }) => {
  const dispatch = useDispatch();

  const amount = useSelector((state) => select(state, id).amount);

  const amountChanged = useCallback(
    (e, value) => {
      const changes = { id, changes: { amount: value } };
      dispatch(update(changes));
    },
    [dispatch],
  );

  return (
    <TextField
      onGetErrorMessage={getNumberErrorMessage}
      value={amount}
      className={className}
      onChange={amountChanged}
    />
  );
};

export default React.memo(Amount);
