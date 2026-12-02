import { combineReducers } from '@reduxjs/toolkit';

import documentsReducer from '../features/Documents/redux/Documents';
import searchBarDataReducer from '../features/Documents/redux/SearchBarData';
import listDataReducer from '../features/Documents/redux/ListData';

import documentStatusReducer from '../features/Document/redux/DocumentStatus';
import documentDataReducer from '../features/Document/redux/DocumentData';
import positionReducer from '../features/Document/redux/Positions';
import alternativesReducer from '../features/Document/redux/Alternatives';

export default combineReducers({
  documents: documentsReducer,
  searchBarData: searchBarDataReducer,
  listData: listDataReducer,

  documentStatus: documentStatusReducer,
  documentData: documentDataReducer,
  positions: positionReducer,
  alternatives: alternativesReducer,
});
