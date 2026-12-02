import React, { useCallback } from 'react';

import { useDispatch, useSelector } from 'react-redux';

import { TextField } from '@fluentui/react/lib/TextField';

import { getNumberErrorMessage } from '../../../../../../utils/numberUtils';

const Price = ({ id, select, update, className }) => {
  const dispatch = useDispatch();

  const price = useSelector((state) => select(state, id).price);

  const priceChanged = useCallback(
    (e, value) => {
      dispatch(update({ id, changes: { price: value } }));
    },
    [dispatch],
  );

  return (
    <TextField
      onGetErrorMessage={getNumberErrorMessage}
      className={className}
      value={price}
      onChange={priceChanged}
      suffix="€"
    />
  );
};

export default React.memo(Price);
