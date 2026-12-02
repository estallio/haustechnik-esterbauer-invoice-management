import React from 'react';

import { useSelector } from 'react-redux';

import { TextField } from '@fluentui/react/lib/TextField';

import {
  currencyFormat,
  textToNumber,
} from '../../../../../../utils/numberUtils';

const Sum = ({ id, select, className }) => {
  const price = useSelector((state) => select(state, id).price);

  const amount = useSelector((state) => select(state, id).amount);

  return (
    <TextField
      value={currencyFormat(
        textToNumber(price || 0) * textToNumber(amount || 0),
        false,
      )}
      suffix="€"
      className={className}
      readOnly
    />
  );
};

export default React.memo(Sum);
