package com.hw3238.fxscalpb;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(FxAutoTradePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
